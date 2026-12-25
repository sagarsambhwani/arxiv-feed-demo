import { fetchLatestArxivPapers } from './arxiv';
import {
  buildFlashcardSummaryReply,
  EST_NEURONS_CHAT,
  EST_NEURONS_FLASHCARD,
  getCachedQaReply,
  getQuotaSnapshot,
  incrementQaCacheHit,
  isFlashcardReuseEnabled,
  isQuotaCapsEnabled,
  loadCachedPresetKeysMap,
  normalizePresetKey,
  recordAiUsage,
  saveCachedQaReply,
} from './finops';
import { embedPendingPapers } from './embeddings';
import {
  buildGroundingReport,
  flattenFlashcardText,
} from './grounding';
import { checkMissingHtmlAvailability, syncMomentumSignals } from './momentum';
import {
  buildChatSystemPrompt,
  extractFinishReason,
  extractReasoningChars,
  sanitizeHistoryMessages,
  stripArxivVersion,
  stripThinkBlocks,
} from './prompts';
import { checkRateLimit, pruneExpiredRateLimits } from './ratelimit';
import { rankPapers } from './recommender';
import type {
  Env,
  ExecutionContext,
  FeedbackAction,
  InteractionAction,
  InteractionSignal,
  PaperFlashcard,
  PaperRow,
  ScheduledController,
} from './types';

const INTERACTION_ACTIONS = new Set<InteractionAction>([
  'ai_ask',
  'flashcard_open',
  'pdf_open',
  'html_open',
  'bibtex_copy',
  'quick_pass',
  'more_like_this',
]);

const DEFAULT_MODEL = '@cf/google/gemma-4-26b-a4b-it';
const INGEST_COOLDOWN_MS = 60_000;
const MAX_ABSTRACT_CHARS = 3_500;
const MAX_CHAT_BODY_BYTES = 32_768;
const MAX_SMALL_BODY_BYTES = 8_192;

const ALLOWED_PROD_ORIGINS = new Set<string>([]);

const ALLOWED_LOCALHOST_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
]);

function isOriginAllowed(origin: string, env: Env): boolean {
  if (!origin) return true;
  if (ALLOWED_PROD_ORIGINS.has(origin)) return true;

  const extraOrigins = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (extraOrigins.includes(origin)) return true;

  if (env.ALLOW_LOCALHOST === 'true' && ALLOWED_LOCALHOST_ORIGINS.has(origin)) return true;

  return false;
}

function getCorsHeaders(request: Request, env: Env): {
  headers: Record<string, string>;
  originAllowed: boolean;
} {
  const origin = request.headers.get('Origin') ?? '';
  const originAllowed = isOriginAllowed(origin, env);

  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-ingest-key',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };

  if (originAllowed && origin) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return { headers, originAllowed };
}

function jsonResponse(
  body: unknown,
  status: number,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...corsHeaders,
    },
  });
}

function rateLimitResponse(
  retryAfterSec: number,
  corsHeaders: Record<string, string>,
): Response {
  return jsonResponse(
    {
      error: 'Too many requests. Please try again shortly.',
      code: 'rate_limited',
      retryAfterSec,
    },
    429,
    {
      ...corsHeaders,
      'Retry-After': String(retryAfterSec),
    },
  );
}

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  const len = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < len; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

async function readJsonWithLimit(
  request: Request,
  maxBytes: number,
  options?: { allowEmpty?: boolean },
): Promise<
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413; error: string }
> {
  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, status: 413, error: 'Request payload too large.' };
    }
  }

  let totalBytes = 0;
  const chunks: Uint8Array[] = [];
  if (request.body) {
    const reader = request.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false, status: 413, error: 'Request payload too large.' };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }

  if (totalBytes === 0) {
    if (options?.allowEmpty) return { ok: true, value: undefined };
    return { ok: false, status: 400, error: 'Invalid JSON body.' };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const text = new TextDecoder().decode(combined);
  if (!text.trim()) {
    if (options?.allowEmpty) return { ok: true, value: undefined };
    return { ok: false, status: 400, error: 'Invalid JSON body.' };
  }

  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON body.' };
  }
}

function isUnknownParamError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /unknown|unexpected|additional|invalid.*(param|field|propert)|schema|chat_template_kwargs|enable_thinking|unsupported/i.test(
    msg,
  );
}

async function runAiWithThinkingGuard(
  env: Env,
  model: string,
  baseInput: Record<string, unknown>,
): Promise<unknown> {
  try {
    return await env.AI.run(model, {
      ...baseInput,
      chat_template_kwargs: { enable_thinking: false },
    });
  } catch (err) {
    if (!isUnknownParamError(err)) throw err;
    console.log(
      JSON.stringify({
        event: 'ai_retry_without_thinking_kwargs',
        model,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return await env.AI.run(model, baseInput);
  }
}

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /429|quota|neuron|rate.?limit|capacity|daily limit/i.test(msg);
}

function extractTextFromAiResult(result: unknown): string {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return '';

  const obj = result as Record<string, unknown>;
  if (typeof obj.response === 'string') return obj.response;
  if (obj.response && typeof obj.response === 'object') {
    return JSON.stringify(obj.response);
  }

  const choices = obj.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const first = choices[0] as Record<string, unknown>;
    const message = first.message as Record<string, unknown> | undefined;
    if (message) {
      if (typeof message.content === 'string') return message.content;
      if (Array.isArray(message.content)) {
        return message.content
          .map((part) => {
            if (typeof part === 'string') return part;
            if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
              return (part as { text: string }).text;
            }
            return '';
          })
          .join('');
      }
    }
    if (typeof first.text === 'string') return first.text;
  }

  if (typeof obj.output_text === 'string') return obj.output_text;
  return '';
}

function normalizeOptionalField(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^(null|none|n\/a|not stated|not mentioned|not specified)\.?$/i.test(trimmed)) {
    return null;
  }
  return trimmed.slice(0, 320);
}

function parseFlashcardJson(rawText: string): PaperFlashcard | null {
  const stripped = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start < 0 || end <= start) return null;

  try {
    const parsed = JSON.parse(stripped.slice(start, end + 1)) as Record<string, unknown>;
    const tldr = typeof parsed.tldr === 'string' ? parsed.tldr.trim() : '';
    const keyFinding =
      typeof parsed.key_finding === 'string'
        ? parsed.key_finding.trim()
        : typeof parsed.keyFinding === 'string'
          ? parsed.keyFinding.trim()
          : '';

    if (!tldr || !keyFinding) return null;

    return {
      tldr: tldr.slice(0, 260),
      problem: normalizeOptionalField(parsed.problem),
      approach: normalizeOptionalField(parsed.approach),
      key_finding: keyFinding.slice(0, 360),
      limitations: normalizeOptionalField(parsed.limitations),
    };
  } catch {
    return null;
  }
}

function sanitizeClientId(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(trimmed)) return null;
  return trimmed;
}

async function runArxivIngest(env: Env, source: 'cron' | 'manual'): Promise<{
  inserted: number;
  skippedCooldown?: boolean;
}> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (source === 'manual') {
    const state = await env.DB.prepare('SELECT value FROM ingest_state WHERE key = ?')
      .bind('last_ingest_ms')
      .first<{ value: string }>();
    const lastMs = state ? Number.parseInt(state.value, 10) : 0;
    if (lastMs && nowMs - lastMs < INGEST_COOLDOWN_MS) {
      return { inserted: 0, skippedCooldown: true };
    }
  }

  const fetched = await fetchLatestArxivPapers();
  if (fetched.length === 0) {
    return { inserted: 0 };
  }

  const stmt = env.DB.prepare(`
    INSERT INTO papers (
      id, arxiv_id, version, category, categories_json,
      title, authors, authors_json, abstract, published_at, updated_at, fetched_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      arxiv_id = excluded.arxiv_id,
      version = excluded.version,
      category = excluded.category,
      categories_json = excluded.categories_json,
      title = excluded.title,
      authors = excluded.authors,
      authors_json = excluded.authors_json,
      abstract = excluded.abstract,
      updated_at = excluded.updated_at,
      fetched_at = excluded.fetched_at
  `);

  const batch = fetched.map((p) =>
    stmt.bind(
      p.id,
      p.arxivId,
      p.version,
      p.category,
      JSON.stringify(p.categories),
      p.title,
      p.authors,
      JSON.stringify(p.authorsJson ?? []),
      p.abstract,
      p.publishedAt,
      p.updatedAt,
      nowIso,
    ),
  );

  batch.push(
    env.DB.prepare(`
      INSERT INTO ingest_state (key, value, updated_at)
      VALUES ('last_ingest_ms', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).bind(String(nowMs), nowIso),
  );

  batch.push(
    env.DB.prepare(`
      INSERT INTO ingest_state (key, value, updated_at)
      VALUES ('last_ingest_count', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).bind(String(fetched.length), nowIso),
  );

  await env.DB.batch(batch);
  console.log(JSON.stringify({ event: 'arxiv_ingest', source, count: fetched.length }));
  return { inserted: fetched.length };
}

function quotaExceededResponse(
  quota: Awaited<ReturnType<typeof getQuotaSnapshot>>,
  corsHeaders: Record<string, string>,
): Response {
  const message =
    quota.degradedReason === 'user_cap'
      ? `You’ve reached your daily limit (${quota.userLimit} AI requests, resets at 00:00 UTC). Cached answers, flashcards, and abstracts are still free.`
      : 'Daily shared AI limit reached (resets at 00:00 UTC). Cached answers, flashcards, and abstracts are still free.';
  return jsonResponse(
    {
      error: message,
      code: 'quota_exceeded',
      degradedReason: quota.degradedReason,
      quota,
    },
    429,
    corsHeaders,
  );
}

async function handleGetHealth(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const counts = await env.DB.prepare(
    'SELECT (SELECT COUNT(*) FROM papers) AS papers, (SELECT COUNT(*) FROM flashcards) AS flashcards',
  ).first<{ papers: number; flashcards: number }>();

  const lastIngest = await env.DB.prepare(
    "SELECT value, updated_at FROM ingest_state WHERE key = 'last_ingest_ms'",
  ).first<{ value: string; updated_at: string }>();

  const url = new URL(request.url);
  const clientId = sanitizeClientId(url.searchParams.get('clientId'));
  const quota = await getQuotaSnapshot(env, clientId).catch(() => null);

  return jsonResponse(
    {
      ok: true,
      model: env.AI_MODEL || DEFAULT_MODEL,
      papers: counts?.papers ?? 0,
      cachedFlashcards: counts?.flashcards ?? 0,
      lastIngestAt: lastIngest?.updated_at ?? null,
      ...(quota ? { quota } : {}),
    },
    200,
    corsHeaders,
  );
}

function sanitizeStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().slice(0, maxLen);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

async function loadUserPreferences(
  env: Env,
  clientId: string | null,
): Promise<{ categories: string[]; keywords: string[] }> {
  if (!clientId) return { categories: [], keywords: [] };
  const row = await env.DB.prepare(
    'SELECT categories_json, keywords_json FROM user_preferences WHERE client_id = ?',
  )
    .bind(clientId)
    .first<{ categories_json: string; keywords_json: string }>();

  if (!row) return { categories: [], keywords: [] };
  let categories: string[] = [];
  let keywords: string[] = [];
  try {
    categories = sanitizeStringList(JSON.parse(row.categories_json), 12, 24);
  } catch {
    categories = [];
  }
  try {
    keywords = sanitizeStringList(JSON.parse(row.keywords_json), 48, 40);
  } catch {
    keywords = [];
  }
  return { categories, keywords };
}

async function handleGetPreferences(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const url = new URL(request.url);
  const clientId = sanitizeClientId(url.searchParams.get('clientId'));
  if (!clientId) {
    return jsonResponse({ error: 'Valid clientId is required.' }, 400, corsHeaders);
  }
  const prefs = await loadUserPreferences(env, clientId);
  return jsonResponse({ clientId, ...prefs }, 200, corsHeaders);
}

async function handleSavePreferences(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const parsed = await readJsonWithLimit(request, MAX_SMALL_BODY_BYTES);
  if (!parsed.ok) {
    if (parsed.status === 400) {
      const rl = await checkRateLimit(env, request, 'preferences');
      if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec, corsHeaders);
    }
    return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
  }

  const payload = (parsed.value && typeof parsed.value === 'object' ? parsed.value : {}) as {
    clientId?: unknown;
    displayName?: unknown;
    categories?: unknown;
    keywords?: unknown;
  };

  const clientId = sanitizeClientId(typeof payload.clientId === 'string' ? payload.clientId : null);
  const rl = await checkRateLimit(env, request, 'preferences', { clientId });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec, corsHeaders);

  if (!clientId) {
    return jsonResponse({ error: 'Valid clientId is required.' }, 400, corsHeaders);
  }

  const categories = sanitizeStringList(payload.categories, 16, 24);
  const keywords = sanitizeStringList(payload.keywords, 48, 40);
  const displayName =
    typeof payload.displayName === 'string' ? payload.displayName.trim().slice(0, 40) : null;
  const nowIso = new Date().toISOString();

  await env.DB.prepare(`
    INSERT INTO user_preferences (client_id, display_name, categories_json, keywords_json, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(client_id) DO UPDATE SET
      display_name = excluded.display_name,
      categories_json = excluded.categories_json,
      keywords_json = excluded.keywords_json,
      updated_at = excluded.updated_at
  `)
    .bind(clientId, displayName, JSON.stringify(categories), JSON.stringify(keywords), nowIso)
    .run();

  return jsonResponse({ ok: true, clientId, categories, keywords }, 200, corsHeaders);
}

async function handleGetPapers(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const url = new URL(request.url);
  const category = (url.searchParams.get('category') ?? 'all').trim();
  const clientId = sanitizeClientId(url.searchParams.get('clientId'));
  const favoritesOnly = url.searchParams.get('favoritesOnly') === 'true';
  const limitParam = Number.parseInt(url.searchParams.get('limit') ?? '50', 10);
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 100) : 50;

  const baseSelect = `
    SELECT
      p.id, p.arxiv_id, p.version, p.category, p.categories_json,
      p.title, p.authors, p.authors_json, p.abstract, p.published_at, p.updated_at, p.fetched_at,
      f.version AS fc_version,
      f.tldr AS fc_tldr,
      f.problem AS fc_problem,
      f.approach AS fc_approach,
      f.key_finding AS fc_key_finding,
      f.limitations AS fc_limitations
    FROM papers p
    LEFT JOIN flashcards f ON f.paper_id = p.id AND f.version = p.version
  `;

  // Ensure Favorites always returns ALL starred papers even beyond the latest 100
  const rowsResult = favoritesOnly && clientId
    ? await env.DB.prepare(`
        ${baseSelect}
        INNER JOIN paper_feedback pf
          ON pf.paper_id = p.id AND pf.client_id = ? AND pf.action = 'star'
        ORDER BY pf.updated_at DESC
        LIMIT 200
      `)
        .bind(clientId)
        .all<PaperRow>()
    : await env.DB.prepare(`
        ${baseSelect}
        ORDER BY p.published_at DESC
        LIMIT 200
      `).all<PaperRow>();

  const allRows = rowsResult.results ?? [];

  const starredIds = new Set<string>();
  const viewedIds = new Set<string>();
  const skippedIds = new Set<string>();
  let reviewedToday = 0;

  if (!clientId) {
    const starredCsv = url.searchParams.get('starred');
    if (starredCsv) {
      for (const part of starredCsv.split(',').slice(0, 50)) {
        const id = part.trim();
        if (id) starredIds.add(id);
      }
    }
  }

  const todayPrefix = new Date().toISOString().slice(0, 10);
  const starredUpdatedAt = new Map<string, string>();
  const skippedUpdatedAt = new Map<string, string>();
  let interactions: InteractionSignal[] = [];

  if (clientId) {
    const [fbResult, ixResult] = await Promise.all([
      env.DB.prepare(
        'SELECT paper_id, action, updated_at FROM paper_feedback WHERE client_id = ?',
      )
        .bind(clientId)
        .all<{ paper_id: string; action: FeedbackAction; updated_at: string }>(),
      env.DB.prepare(
        'SELECT paper_id, action, weight_hint, updated_at FROM paper_interactions WHERE client_id = ? ORDER BY updated_at DESC LIMIT 150',
      )
        .bind(clientId)
        .all<{
          paper_id: string;
          action: InteractionAction;
          weight_hint: number | null;
          updated_at: string;
        }>()
        .catch(() => ({ results: [] })),
    ]);

    for (const row of fbResult.results ?? []) {
      if (row.action === 'star') {
        starredIds.add(row.paper_id);
        starredUpdatedAt.set(row.paper_id, row.updated_at);
      } else if (row.action === 'view') {
        viewedIds.add(row.paper_id);
        if (row.updated_at?.startsWith(todayPrefix)) reviewedToday += 1;
      } else if (row.action === 'skip') {
        skippedIds.add(row.paper_id);
        skippedUpdatedAt.set(row.paper_id, row.updated_at);
      }
    }

    interactions = (ixResult.results ?? []).map((r) => ({
      paperId: r.paper_id,
      action: r.action,
      updatedAt: r.updated_at,
      weightHint: r.weight_hint,
    }));
  }

  const prefs = await loadUserPreferences(env, clientId);
  const [cachedPresetsMap, quota] = await Promise.all([
    loadCachedPresetKeysMap(
      env,
      allRows.map((r) => r.id),
    ).catch(() => new Map<string, string[]>()),
    getQuotaSnapshot(env, clientId).catch(() => null),
  ]);
  const versionByPaper = new Map<string, number>();
  for (const r of allRows) versionByPaper.set(r.id, r.version);

  const ranked = rankPapers(
    allRows,
    {
      starredIds,
      viewedIds,
      skippedIds,
      starredUpdatedAt,
      skippedUpdatedAt,
      interactions,
      preferredCategories: new Set(prefs.categories),
      preferredKeywords: prefs.keywords,
      clientId,
    },
    { categoryFilter: category, useV2: env.ENABLE_RECSYS_V2 !== 'false' },
  ).map((p) => {
    const v = versionByPaper.get(p.id) ?? 1;
    const rawAbstract = allRows.find((r) => r.id === p.id)?.abstract ?? p.abstract.join(' ');
    const flashcardGrounding = p.flashcard
      ? buildGroundingReport(flattenFlashcardText(p.flashcard), rawAbstract)
      : null;
    return {
      ...p,
      hasFlashcard: Boolean(p.flashcard),
      flashcardGrounding,
      cachedPresetKeys: cachedPresetsMap.get(`${p.id}@${v}`) ?? [],
    };
  });

  const filtered =
    category && category !== 'all'
      ? ranked.filter((p) => p.category === category || p.categories.includes(category))
      : ranked;

  return jsonResponse(
    {
      papers: filtered.slice(0, limit),
      personalized:
        starredIds.size > 0 ||
        viewedIds.size > 0 ||
        prefs.categories.length > 0 ||
        prefs.keywords.length > 0,
      preferences: prefs,
      starredIds: [...starredIds],
      skippedIds: [...skippedIds],
      reviewedToday,
      totalPool: allRows.length,
      ...(quota ? { quota } : {}),
    },
    200,
    corsHeaders,
  );
}

async function handleFeedback(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const parsed = await readJsonWithLimit(request, MAX_SMALL_BODY_BYTES);
  if (!parsed.ok) {
    if (parsed.status === 400) {
      const rl = await checkRateLimit(env, request, 'feedback');
      if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec, corsHeaders);
    }
    return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
  }

  const payload = (parsed.value && typeof parsed.value === 'object' ? parsed.value : {}) as {
    clientId?: unknown;
    paperId?: unknown;
    action?: unknown;
    active?: unknown;
  };

  const clientId = sanitizeClientId(typeof payload.clientId === 'string' ? payload.clientId : null);
  const rl = await checkRateLimit(env, request, 'feedback', { clientId });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec, corsHeaders);

  const paperId = typeof payload.paperId === 'string' ? payload.paperId.trim() : '';
  const action = payload.action;
  const active = payload.active !== false;
  const isFeedback = action === 'star' || action === 'view' || action === 'skip';
  const isInteraction =
    typeof action === 'string' && INTERACTION_ACTIONS.has(action as InteractionAction);

  if (!clientId || !paperId || (!isFeedback && !isInteraction)) {
    return jsonResponse({ error: 'Invalid feedback parameters.' }, 400, corsHeaders);
  }

  // Only store feedback for papers present in D1 to keep FK integrity
  const exists = await env.DB.prepare('SELECT id FROM papers WHERE id = ?')
    .bind(paperId)
    .first<{ id: string }>();
  if (!exists) {
    return jsonResponse({ ok: true, ignored: true }, 200, corsHeaders);
  }

  const nowIso = new Date().toISOString();
  if (isInteraction) {
    if (active) {
      await env.DB.prepare(`
        INSERT INTO paper_interactions (client_id, paper_id, action, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(client_id, paper_id, action) DO UPDATE SET updated_at = excluded.updated_at
      `)
        .bind(clientId, paperId, action, nowIso)
        .run();
    } else {
      await env.DB.prepare(
        'DELETE FROM paper_interactions WHERE client_id = ? AND paper_id = ? AND action = ?',
      )
        .bind(clientId, paperId, action)
        .run();
    }
    return jsonResponse({ ok: true }, 200, corsHeaders);
  }

  if (active && (action === 'star' || action === 'skip')) {
    const opposite = action === 'star' ? 'skip' : 'star';
    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO paper_feedback (client_id, paper_id, action, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(client_id, paper_id, action) DO UPDATE SET updated_at = excluded.updated_at
      `).bind(clientId, paperId, action, nowIso),
      env.DB.prepare(
        'DELETE FROM paper_feedback WHERE client_id = ? AND paper_id = ? AND action = ?',
      ).bind(clientId, paperId, opposite),
    ]);
  } else if (active) {
    await env.DB.prepare(`
      INSERT INTO paper_feedback (client_id, paper_id, action, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(client_id, paper_id, action) DO UPDATE SET updated_at = excluded.updated_at
    `)
      .bind(clientId, paperId, action, nowIso)
      .run();
  } else {
    await env.DB.prepare(
      'DELETE FROM paper_feedback WHERE client_id = ? AND paper_id = ? AND action = ?',
    )
      .bind(clientId, paperId, action)
      .run();
  }

  return jsonResponse({ ok: true }, 200, corsHeaders);
}

async function handleFlashcard(
  paperId: string,
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  let cleanId: string;
  try {
    cleanId = decodeURIComponent(paperId).trim();
  } catch {
    return jsonResponse({ error: 'Invalid paper id encoding.' }, 400, corsHeaders);
  }
  if (!cleanId) {
    return jsonResponse({ error: 'Missing paper id.' }, 400, corsHeaders);
  }

  const parsedBody = await readJsonWithLimit(request, MAX_SMALL_BODY_BYTES, { allowEmpty: true });
  if (!parsedBody.ok) {
    if (parsedBody.status === 400) {
      const rl = await checkRateLimit(env, request, 'flashcard');
      if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec, corsHeaders);
    }
    return jsonResponse({ error: parsedBody.error }, parsedBody.status, corsHeaders);
  }

  const body = (
    parsedBody.value && typeof parsedBody.value === 'object' ? parsedBody.value : {}
  ) as { clientId?: unknown; title?: unknown; abstract?: unknown };

  const rawClientId = sanitizeClientId(typeof body.clientId === 'string' ? body.clientId : null);
  const logClientId = rawClientId ?? '_shared';

  const rl = await checkRateLimit(env, request, 'flashcard', { clientId: rawClientId });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec, corsHeaders);

  // 1. Load paper metadata first so flashcard cache checks exact version match
  let title = '';
  let abstract = '';
  let version = 1;
  let inDb = false;

  const dbPaper = await env.DB.prepare(
    'SELECT title, abstract, version FROM papers WHERE id = ?',
  )
    .bind(cleanId)
    .first<{ title: string; abstract: string; version: number }>();

  if (dbPaper) {
    title = dbPaper.title;
    abstract = dbPaper.abstract;
    version = dbPaper.version;
    inDb = true;
  }

  // 2. Check permanent D1 cache matching current arXiv version (0 AI neurons!)
  const cached = await env.DB.prepare(
    inDb
      ? `SELECT tldr, problem, approach, key_finding, limitations, model, version
         FROM flashcards
         WHERE paper_id = ? AND version = ?`
      : `SELECT tldr, problem, approach, key_finding, limitations, model, version
         FROM flashcards
         WHERE paper_id = ?`,
  )
    .bind(...(inDb ? [cleanId, version] : [cleanId]))
    .first<{
      tldr: string;
      problem: string | null;
      approach: string | null;
      key_finding: string;
      limitations: string | null;
      model: string;
      version: number;
    }>();

  if (cached) {
    ctx.waitUntil(
      recordAiUsage(env, {
        clientId: rawClientId,
        actionType: 'flashcard',
        source: 'flashcard_cache',
        estNeurons: 0,
      }).catch(() => {}),
    );
    const quota = await getQuotaSnapshot(env, rawClientId).catch(() => null);
    const fcObj = {
      tldr: cached.tldr,
      problem: cached.problem,
      approach: cached.approach,
      key_finding: cached.key_finding,
      limitations: cached.limitations,
    };
    const grounding = abstract
      ? buildGroundingReport(flattenFlashcardText(fcObj), abstract)
      : null;
    return jsonResponse(
      {
        flashcard: fcObj,
        ...(grounding ? { grounding } : {}),
        cached: true,
        source: 'flashcard_cache',
        lastCallCostCredits: 0,
        model: cached.model,
        version: cached.version,
        ...(quota ? { quota } : {}),
      },
      200,
      corsHeaders,
    );
  }

  if (isQuotaCapsEnabled(env)) {
    const preQuota = await getQuotaSnapshot(env, rawClientId, { actionType: 'flashcard' }).catch(
      () => null,
    );
    if (preQuota?.degradedReason) {
      return quotaExceededResponse(preQuota, corsHeaders);
    }
  }

  if (!inDb) {
    if (typeof body.title === 'string') title = body.title.trim();
    if (typeof body.abstract === 'string') abstract = body.abstract.trim();
  }

  if (!title || !abstract) {
    return jsonResponse({ error: 'Paper title and abstract are required.' }, 400, corsHeaders);
  }

  const clippedAbstract = abstract.slice(0, MAX_ABSTRACT_CHARS);
  const model = env.AI_MODEL_FLASHCARD || env.AI_MODEL || DEFAULT_MODEL;

  const systemPrompt = [
    'You summarize arXiv paper abstracts into a tiny JSON flashcard.',
    'Use ONLY facts explicitly stated in the provided abstract. Do NOT guess or extrapolate.',
    'Return ONLY valid JSON with these exact keys:',
    '{"tldr":"<=22 words plain summary","problem":"string or null","approach":"string or null","key_finding":"main result or contribution","limitations":"string or null"}',
    'Set problem, approach, or limitations to null if not explicitly stated in the abstract.',
  ].join('\n');

  let parsed: PaperFlashcard | null = null;
  try {
    const aiResult = await runAiWithThinkingGuard(env, model, {
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `Title: ${title}\n\nAbstract:\n${clippedAbstract}` },
      ],
      max_tokens: 320,
      temperature: 0.1,
    });

    const rawText = stripThinkBlocks(extractTextFromAiResult(aiResult));
    parsed = parseFlashcardJson(rawText);

    if (!parsed) {
      ctx.waitUntil(
        recordAiUsage(env, {
          clientId: rawClientId,
          actionType: 'flashcard',
          source: 'error',
          estNeurons: 0,
        }).catch(() => {}),
      );
      console.log(
        JSON.stringify({
          event: 'flashcard_parse_failed',
          paperId: cleanId,
          clientId: logClientId,
          model,
          sample: rawText.slice(0, 220),
        }),
      );
      return jsonResponse(
        { error: 'AI returned an unreadable flashcard. Please retry.' },
        502,
        corsHeaders,
      );
    }
  } catch (err) {
    ctx.waitUntil(
      recordAiUsage(env, {
        clientId: rawClientId,
        actionType: 'flashcard',
        source: 'error',
        estNeurons: 0,
      }).catch(() => {}),
    );
    console.log(
      JSON.stringify({
        event: 'flashcard_error',
        paperId: cleanId,
        clientId: logClientId,
        model,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    if (isQuotaError(err)) {
      return jsonResponse(
        { error: 'Daily AI limit reached (resets at 00:00 UTC).' },
        429,
        corsHeaders,
      );
    }
    return jsonResponse({ error: 'Unable to generate flashcard right now.' }, 502, corsHeaders);
  }

  // Persist generated flashcard outside AI try/catch so a D1 write failure never discards a paid result
  if (inDb) {
    try {
      await env.DB.prepare(`
        INSERT INTO flashcards (paper_id, version, tldr, problem, approach, key_finding, limitations, model, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(paper_id) DO UPDATE SET
          version = excluded.version,
          tldr = excluded.tldr,
          problem = excluded.problem,
          approach = excluded.approach,
          key_finding = excluded.key_finding,
          limitations = excluded.limitations,
          model = excluded.model,
          created_at = excluded.created_at
      `)
        .bind(
          cleanId,
          version,
          parsed.tldr,
          parsed.problem,
          parsed.approach,
          parsed.key_finding,
          parsed.limitations,
          model,
          new Date().toISOString(),
        )
        .run();
    } catch (dbErr) {
      console.log(
        JSON.stringify({
          event: 'flashcard_db_write_error',
          paperId: cleanId,
          clientId: logClientId,
          model,
          error: dbErr instanceof Error ? dbErr.message : String(dbErr),
        }),
      );
    }
  }

  await recordAiUsage(env, {
    clientId: rawClientId,
    actionType: 'flashcard',
    source: 'live',
    estNeurons: EST_NEURONS_FLASHCARD,
  }).catch(() => {});
  const postQuota = await getQuotaSnapshot(env, rawClientId).catch(() => null);
  const liveGrounding = buildGroundingReport(flattenFlashcardText(parsed), abstract);

  return jsonResponse(
    {
      flashcard: parsed,
      grounding: liveGrounding,
      cached: false,
      source: 'live',
      lastCallCostCredits: 1,
      model,
      ...(postQuota ? { quota: postQuota } : {}),
    },
    200,
    corsHeaders,
  );
}

async function handleChat(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const parsedBody = await readJsonWithLimit(request, MAX_CHAT_BODY_BYTES);
  if (!parsedBody.ok) {
    if (parsedBody.status === 400) {
      const rl = await checkRateLimit(env, request, 'chat');
      if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec, corsHeaders);
    }
    return jsonResponse({ error: parsedBody.error }, parsedBody.status, corsHeaders);
  }

  const payload = (
    parsedBody.value && typeof parsedBody.value === 'object' ? parsedBody.value : {}
  ) as {
    clientId?: unknown;
    paperId?: unknown;
    paper?: {
      arxivId?: unknown;
      title?: unknown;
      authors?: unknown;
      category?: unknown;
      abstract?: unknown;
    };
    messages?: unknown;
  };

  const clientId = sanitizeClientId(typeof payload.clientId === 'string' ? payload.clientId : null);
  const rl = await checkRateLimit(env, request, 'chat', { clientId });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec, corsHeaders);

  const cleanMessages = sanitizeHistoryMessages(payload.messages);
  if (cleanMessages.length === 0) {
    return jsonResponse({ error: 'Paper context and question are required.' }, 400, corsHeaders);
  }

  const explicitPaperId =
    typeof payload.paperId === 'string' ? stripArxivVersion(payload.paperId) : '';
  const fallbackArxivId =
    typeof payload.paper?.arxivId === 'string' ? stripArxivVersion(payload.paper.arxivId) : '';
  const lookupId = explicitPaperId || fallbackArxivId;

  const dbPaper = lookupId
    ? await env.DB.prepare(
        'SELECT id, arxiv_id, version, title, authors, category, abstract FROM papers WHERE id = ?',
      )
        .bind(lookupId)
        .first<{
          id: string;
          arxiv_id: string;
          version: number;
          title: string;
          authors: string;
          category: string;
          abstract: string;
        }>()
    : null;

  let paperContext: {
    arxivId: string;
    title: string;
    authors: string;
    category: string;
    abstract: string;
  };

  if (dbPaper) {
    paperContext = {
      arxivId: dbPaper.arxiv_id,
      title: dbPaper.title,
      authors: dbPaper.authors,
      category: dbPaper.category,
      abstract: dbPaper.abstract,
    };
  } else if (env.STRICT_CANONICAL_PAPER !== 'false') {
    return jsonResponse({ error: 'Paper not found.' }, 404, corsHeaders);
  } else {
    const title = typeof payload.paper?.title === 'string' ? payload.paper.title.trim() : '';
    const abstract =
      typeof payload.paper?.abstract === 'string' ? payload.paper.abstract.trim() : '';
    if (!title || !abstract) {
      return jsonResponse({ error: 'Paper context and question are required.' }, 400, corsHeaders);
    }
    paperContext = {
      arxivId: typeof payload.paper?.arxivId === 'string' ? payload.paper.arxivId.trim() : '',
      title,
      authors: typeof payload.paper?.authors === 'string' ? payload.paper.authors.trim() : '',
      category: typeof payload.paper?.category === 'string' ? payload.paper.category.trim() : '',
      abstract,
    };
  }

  // Phase 1 zero-credit cache reuse: turn 1 canonical presets only
  const lastMsg = cleanMessages[cleanMessages.length - 1];
  const isTurnOne = cleanMessages.length === 1 && lastMsg?.role === 'user';
  const presetKey = isTurnOne ? normalizePresetKey(lastMsg.content) : null;

  if (dbPaper && presetKey) {
    // 1. Reuse version-matched flashcard for "Summarize paper" (0 AI neurons!)
    if (presetKey === 'summarize' && isFlashcardReuseEnabled(env)) {
      const fcRow = await env.DB.prepare(
        'SELECT tldr, problem, approach, key_finding, limitations, model FROM flashcards WHERE paper_id = ? AND version = ?',
      )
        .bind(dbPaper.id, dbPaper.version)
        .first<{
          tldr: string;
          problem: string | null;
          approach: string | null;
          key_finding: string;
          limitations: string | null;
          model: string;
        }>()
        .catch(() => null);

      if (fcRow?.tldr && fcRow?.key_finding) {
        ctx.waitUntil(
          recordAiUsage(env, {
            clientId,
            actionType: 'chat',
            source: 'flashcard_reuse',
            estNeurons: 0,
          }).catch(() => {}),
        );
        const quota = await getQuotaSnapshot(env, clientId).catch(() => null);
        const reply = buildFlashcardSummaryReply(fcRow);
        const grounding = buildGroundingReport(reply, dbPaper.abstract);
        return jsonResponse(
          {
            reply,
            grounding,
            model: fcRow.model,
            source: 'flashcard_reuse',
            cached: true,
            presetKey,
            lastCallCostCredits: 0,
            ...(quota ? { quota } : {}),
          },
          200,
          corsHeaders,
        );
      }
    }

    // 2. Shared qa_cache hit for canonical presets (0 AI neurons!)
    const cachedQa = await getCachedQaReply(env, dbPaper.id, dbPaper.version, presetKey).catch(
      () => null,
    );
    if (cachedQa?.reply) {
      ctx.waitUntil(
        Promise.all([
          incrementQaCacheHit(env, dbPaper.id, dbPaper.version, presetKey).catch(() => {}),
          recordAiUsage(env, {
            clientId,
            actionType: 'chat',
            source: 'qa_cache',
            estNeurons: 0,
          }).catch(() => {}),
        ]),
      );
      const quota = await getQuotaSnapshot(env, clientId).catch(() => null);
      const grounding = buildGroundingReport(cachedQa.reply, dbPaper.abstract);
      return jsonResponse(
        {
          reply: cachedQa.reply,
          grounding,
          model: cachedQa.model,
          source: 'qa_cache',
          cached: true,
          presetKey,
          lastCallCostCredits: 0,
          ...(quota ? { quota } : {}),
        },
        200,
        corsHeaders,
      );
    }
  }

  // Soft-cap pre-flight before spending AI Neurons
  if (isQuotaCapsEnabled(env)) {
    const preQuota = await getQuotaSnapshot(env, clientId, { actionType: 'chat' }).catch(
      () => null,
    );
    if (preQuota?.degradedReason) {
      return quotaExceededResponse(preQuota, corsHeaders);
    }
  }

  const systemPrompt = buildChatSystemPrompt(paperContext);
  const model = env.AI_MODEL_CHAT || env.AI_MODEL || DEFAULT_MODEL;
  const startMs = Date.now();

  try {
    const aiResult = await runAiWithThinkingGuard(env, model, {
      messages: [{ role: 'system', content: systemPrompt }, ...cleanMessages],
      max_tokens: 380,
      temperature: 0.25,
    });

    const rawText = extractTextFromAiResult(aiResult);
    const reply = stripThinkBlocks(rawText);
    const finishReason = extractFinishReason(aiResult);
    const reasoningChars = extractReasoningChars(rawText, aiResult);
    const latencyMs = Date.now() - startMs;

    console.log(
      JSON.stringify({
        event: 'chat_complete',
        paperId: dbPaper?.id ?? lookupId,
        model,
        finishReason,
        latencyMs,
        reasoningChars,
        replyChars: reply.length,
        canonical: Boolean(dbPaper),
      }),
    );

    if (!reply) {
      ctx.waitUntil(
        recordAiUsage(env, {
          clientId,
          actionType: 'chat',
          source: 'error',
          estNeurons: 0,
        }).catch(() => {}),
      );
      return jsonResponse({ error: 'AI returned an empty response.' }, 502, corsHeaders);
    }

    if (dbPaper && presetKey) {
      ctx.waitUntil(
        saveCachedQaReply(env, dbPaper.id, dbPaper.version, presetKey, reply, model).catch(
          () => {},
        ),
      );
    }

    await recordAiUsage(env, {
      clientId,
      actionType: 'chat',
      source: 'live',
      estNeurons: EST_NEURONS_CHAT,
    }).catch(() => {});
    const postQuota = await getQuotaSnapshot(env, clientId).catch(() => null);
    const grounding = buildGroundingReport(reply, paperContext.abstract);

    return jsonResponse(
      {
        reply,
        grounding,
        model,
        source: 'live',
        cached: false,
        ...(presetKey ? { presetKey } : {}),
        lastCallCostCredits: 1,
        ...(postQuota ? { quota: postQuota } : {}),
      },
      200,
      corsHeaders,
    );
  } catch (err) {
    ctx.waitUntil(
      recordAiUsage(env, {
        clientId,
        actionType: 'chat',
        source: 'error',
        estNeurons: 0,
      }).catch(() => {}),
    );
    console.log(
      JSON.stringify({
        event: 'chat_error',
        paperId: dbPaper?.id ?? lookupId,
        model,
        latencyMs: Date.now() - startMs,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    if (isQuotaError(err)) {
      return jsonResponse(
        { error: 'Daily AI limit reached (resets at 00:00 UTC).' },
        429,
        corsHeaders,
      );
    }
    return jsonResponse({ error: 'Unable to reach AI assistant right now.' }, 502, corsHeaders);
  }
}

const TRUST_REASONS = new Set(['Helpful', 'Hallucinated', 'Missed detail', 'Too verbose']);

async function handleTrustFeedback(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const parsed = await readJsonWithLimit(request, MAX_SMALL_BODY_BYTES);
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);

  const payload = (parsed.value && typeof parsed.value === 'object' ? parsed.value : {}) as {
    clientId?: unknown;
    paperId?: unknown;
    targetType?: unknown;
    rating?: unknown;
    reason?: unknown;
    snippet?: unknown;
  };
  const clientId = sanitizeClientId(typeof payload.clientId === 'string' ? payload.clientId : null);
  const paperId = typeof payload.paperId === 'string' ? payload.paperId.trim() : '';
  const targetType = payload.targetType === 'flashcard' || payload.targetType === 'chat'
    ? payload.targetType
    : null;
  const rating = payload.rating === 1 || payload.rating === -1 ? payload.rating : null;
  const reason =
    typeof payload.reason === 'string' && TRUST_REASONS.has(payload.reason.trim())
      ? payload.reason.trim()
      : null;
  const snippet = typeof payload.snippet === 'string' ? payload.snippet.trim().slice(0, 280) : null;

  if (!clientId || !paperId || !targetType || rating === null) {
    return jsonResponse({ error: 'Invalid trust feedback payload.' }, 400, corsHeaders);
  }

  const rl = await checkRateLimit(env, request, 'feedback', { clientId });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec, corsHeaders);

  const exists = await env.DB.prepare('SELECT id FROM papers WHERE id = ?')
    .bind(paperId)
    .first<{ id: string }>();
  if (!exists) return jsonResponse({ ok: true, ignored: true }, 200, corsHeaders);

  await env.DB.prepare(`
    INSERT INTO qa_feedback (client_id, paper_id, target_type, rating, reason, snippet, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)
    .bind(clientId, paperId, targetType, rating, reason, snippet, new Date().toISOString())
    .run();

  return jsonResponse({ ok: true }, 200, corsHeaders);
}

async function handleGetSavedQa(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const url = new URL(request.url);
  const clientId = sanitizeClientId(url.searchParams.get('clientId'));
  if (!clientId) return jsonResponse({ error: 'Valid clientId is required.' }, 400, corsHeaders);

  const res = await env.DB.prepare(`
    SELECT s.id, s.paper_id AS paperId, s.question, s.answer, s.source, s.created_at AS createdAt,
           p.title AS paperTitle, p.arxiv_id AS arxivId
    FROM saved_qa s
    LEFT JOIN papers p ON p.id = s.paper_id
    WHERE s.client_id = ?
    ORDER BY s.created_at DESC
    LIMIT 100
  `)
    .bind(clientId)
    .all();

  return jsonResponse({ items: res.results ?? [] }, 200, corsHeaders);
}

async function handleSaveQa(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const parsed = await readJsonWithLimit(request, MAX_SMALL_BODY_BYTES);
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);

  const payload = (parsed.value && typeof parsed.value === 'object' ? parsed.value : {}) as {
    id?: unknown;
    clientId?: unknown;
    paperId?: unknown;
    question?: unknown;
    answer?: unknown;
    source?: unknown;
  };
  const clientId = sanitizeClientId(typeof payload.clientId === 'string' ? payload.clientId : null);
  const paperId = typeof payload.paperId === 'string' ? payload.paperId.trim() : '';
  const question = typeof payload.question === 'string' ? payload.question.trim().slice(0, 500) : '';
  const answer = typeof payload.answer === 'string' ? payload.answer.trim().slice(0, 2400) : '';
  const source = typeof payload.source === 'string' ? payload.source.trim().slice(0, 40) : null;

  if (!clientId || !paperId || !question || !answer) {
    return jsonResponse({ error: 'Missing required saved Q&A fields.' }, 400, corsHeaders);
  }

  const rl = await checkRateLimit(env, request, 'feedback', { clientId });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec, corsHeaders);

  const id =
    typeof payload.id === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(payload.id.trim())
      ? payload.id.trim()
      : `sqa_${crypto.randomUUID().slice(0, 12)}`;
  const createdAt = new Date().toISOString();

  await env.DB.prepare(`
    INSERT INTO saved_qa (id, client_id, paper_id, question, answer, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `)
    .bind(id, clientId, paperId, question, answer, source, createdAt)
    .run();

  return jsonResponse({ ok: true, id, createdAt }, 200, corsHeaders);
}

async function handleDeleteSavedQa(
  itemId: string,
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const url = new URL(request.url);
  const clientId = sanitizeClientId(url.searchParams.get('clientId'));
  const cleanId = itemId.trim();
  if (!clientId || !cleanId) {
    return jsonResponse({ error: 'Valid clientId and id are required.' }, 400, corsHeaders);
  }
  await env.DB.prepare('DELETE FROM saved_qa WHERE id = ? AND client_id = ?')
    .bind(cleanId, clientId)
    .run();
  return jsonResponse({ ok: true }, 200, corsHeaders);
}

async function handleManualIngest(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  if (!env.INGEST_SECRET) {
    return jsonResponse({ error: 'Ingest endpoint is not configured.' }, 503, corsHeaders);
  }

  const provided = request.headers.get('x-ingest-key') ?? '';
  if (!provided || !timingSafeEqual(provided, env.INGEST_SECRET)) {
    return jsonResponse({ error: 'Unauthorized.' }, 401, corsHeaders);
  }

  const rl = await checkRateLimit(env, request, 'ingest');
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec, corsHeaders);

  try {
    const result = await runArxivIngest(env, 'manual');
    return jsonResponse({ ok: true, ...result }, 200, corsHeaders);
  } catch (err) {
    console.log(
      JSON.stringify({
        event: 'manual_ingest_error',
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return jsonResponse({ error: 'arXiv ingest failed.' }, 502, corsHeaders);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { headers: corsHeaders, originAllowed } = getCorsHeaders(request, env);

    if (!originAllowed) {
      return jsonResponse({ error: 'Origin not allowed.' }, 403, corsHeaders);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      if (request.method === 'GET' && path === '/api/health') {
        return await handleGetHealth(request, env, corsHeaders);
      }

      if (request.method === 'GET' && path === '/api/papers') {
        return await handleGetPapers(request, env, corsHeaders);
      }

      if (request.method === 'GET' && path === '/api/preferences') {
        return await handleGetPreferences(request, env, corsHeaders);
      }

      if (request.method === 'POST' && path === '/api/preferences') {
        return await handleSavePreferences(request, env, corsHeaders);
      }

      if (request.method === 'POST' && path === '/api/feedback') {
        return await handleFeedback(request, env, corsHeaders);
      }

      if (request.method === 'POST' && path.startsWith('/api/flashcard/')) {
        const paperId = path.slice('/api/flashcard/'.length);
        return await handleFlashcard(paperId, request, env, ctx, corsHeaders);
      }

      if (request.method === 'POST' && path === '/api/chat') {
        return await handleChat(request, env, ctx, corsHeaders);
      }

      if (
        request.method === 'POST' &&
        (path === '/api/trust/feedback' || path === '/api/chat/feedback')
      ) {
        return await handleTrustFeedback(request, env, corsHeaders);
      }

      if (request.method === 'GET' && path === '/api/saved-qa') {
        return await handleGetSavedQa(request, env, corsHeaders);
      }

      if (request.method === 'POST' && path === '/api/saved-qa') {
        return await handleSaveQa(request, env, corsHeaders);
      }

      if (request.method === 'DELETE' && path.startsWith('/api/saved-qa/')) {
        return await handleDeleteSavedQa(path.slice('/api/saved-qa/'.length), request, env, corsHeaders);
      }

      if (request.method === 'POST' && path === '/api/ingest') {
        return await handleManualIngest(request, env, corsHeaders);
      }

      return jsonResponse({ error: 'Not found.' }, 404, corsHeaders);
    } catch (err) {
      console.log(
        JSON.stringify({
          event: 'unhandled_error',
          path,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      return jsonResponse({ error: 'Internal server error.' }, 500, corsHeaders);
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runArxivIngest(env, 'cron').catch((err) => {
        console.log(
          JSON.stringify({
            event: 'cron_ingest_error',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }),
    );
    ctx.waitUntil(
      pruneExpiredRateLimits(env).catch((err) => {
        console.log(
          JSON.stringify({
            event: 'rate_limit_prune_error',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }),
    );
    ctx.waitUntil(
      syncMomentumSignals(env).catch((err) => {
        console.log(
          JSON.stringify({
            event: 'momentum_sync_error',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }),
    );
    ctx.waitUntil(
      checkMissingHtmlAvailability(env, 10).catch((err) => {
        console.log(
          JSON.stringify({
            event: 'html_check_error',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }),
    );
    ctx.waitUntil(
      embedPendingPapers(env).catch((err) => {
        console.log(
          JSON.stringify({
            event: 'embed_batch_error',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }),
    );
  },
};
