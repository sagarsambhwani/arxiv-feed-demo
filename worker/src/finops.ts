import type {
  AiActionType,
  AiReplySource,
  DegradedReason,
  Env,
  PaperFlashcard,
  QuotaSnapshot,
} from './types';

export const DEFAULT_USER_DAILY_LIMIT = 30;
export const DEFAULT_SHARED_SOFT_LIMIT = 80;
export const DEFAULT_FLASHCARD_RESERVE = 20;
export const DEFAULT_EST_NEURONS_SOFT_LIMIT = 8_000;

export const EST_NEURONS_CHAT = 60;
export const EST_NEURONS_FLASHCARD = 45;

export type PresetKey =
  | 'summarize'
  | 'key_contribution'
  | 'limitations'
  | 'explain_math'
  | 'compare_baselines'
  | 'who_should_read';

const PRESET_MAP: Record<string, PresetKey> = {
  'summarize paper': 'summarize',
  summarize: 'summarize',
  'give me a summary': 'summarize',
  'summary': 'summarize',
  'tldr': 'summarize',
  'key contribution': 'key_contribution',
  'main contribution': 'key_contribution',
  'what is the key contribution': 'key_contribution',
  limitations: 'limitations',
  'what are the limitations': 'limitations',
  'explain math': 'explain_math',
  'explain the math': 'explain_math',
  'explain the method and key equations': 'explain_math',
  'compare baselines': 'compare_baselines',
  'who should read this': 'who_should_read',
};

export function normalizePresetKey(question: string): PresetKey | null {
  const cleaned = question
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/g, '')
    .replace(/\s+/g, ' ');
  return PRESET_MAP[cleaned] ?? null;
}

export function buildFlashcardSummaryReply(fc: PaperFlashcard): string {
  const lines = [`**TL;DR:** ${fc.tldr}`];
  if (fc.problem) lines.push(`- **Problem:** ${fc.problem}`);
  if (fc.approach) lines.push(`- **Approach:** ${fc.approach}`);
  lines.push(`- **Key finding:** ${fc.key_finding}`);
  if (fc.limitations) lines.push(`- **Limitations:** ${fc.limitations}`);
  return lines.join('\n');
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function getUtcDayBounds(nowMs: number = Date.now()): {
  dateUtc: string;
  resetsAtUtc: string;
} {
  const now = new Date(nowMs);
  const dateUtc = now.toISOString().slice(0, 10);
  const nextMidnight = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0),
  );
  return { dateUtc, resetsAtUtc: nextMidnight.toISOString() };
}

export function isQuotaCapsEnabled(env: Env): boolean {
  return env.ENABLE_QUOTA_CAPS !== 'false';
}

export function isQaCacheEnabled(env: Env): boolean {
  return env.ENABLE_QA_CACHE !== 'false';
}

export function isFlashcardReuseEnabled(env: Env): boolean {
  return env.ENABLE_FLASHCARD_REUSE !== 'false';
}

export function getQuotaLimits(env: Env) {
  return {
    userLimit: parsePositiveInt(env.USER_DAILY_LIMIT, DEFAULT_USER_DAILY_LIMIT),
    sharedLimit: parsePositiveInt(env.SHARED_SOFT_LIMIT, DEFAULT_SHARED_SOFT_LIMIT),
    flashcardReserve: parsePositiveInt(env.FLASHCARD_RESERVE, DEFAULT_FLASHCARD_RESERVE),
    estNeuronsLimit: parsePositiveInt(env.EST_NEURONS_SOFT_LIMIT, DEFAULT_EST_NEURONS_SOFT_LIMIT),
  };
}

interface UsageAggRow {
  total_count: number | null;
  total_neurons: number | null;
}

export async function getQuotaSnapshot(
  env: Env,
  clientId: string | null,
  options?: { nowMs?: number; actionType?: AiActionType },
): Promise<QuotaSnapshot> {
  const { dateUtc, resetsAtUtc } = getUtcDayBounds(options?.nowMs);
  const limits = getQuotaLimits(env);
  const effectiveClient = clientId ?? '_shared';

  const sharedLiveStmt = env.DB.prepare(
    `SELECT COALESCE(SUM(count), 0) AS total_count, COALESCE(SUM(est_neurons), 0) AS total_neurons
     FROM ai_usage_daily
     WHERE date_utc = ? AND source = 'live'`,
  ).bind(dateUtc);

  const userLiveStmt = env.DB.prepare(
    `SELECT COALESCE(SUM(count), 0) AS total_count, COALESCE(SUM(est_neurons), 0) AS total_neurons
     FROM ai_usage_daily
     WHERE date_utc = ? AND client_id = ? AND source = 'live'`,
  ).bind(dateUtc, effectiveClient);

  const cacheHitsStmt = env.DB.prepare(
    `SELECT COALESCE(SUM(count), 0) AS total_count
     FROM ai_usage_daily
     WHERE date_utc = ? AND source IN ('qa_cache', 'flashcard_reuse', 'flashcard_cache')`,
  ).bind(dateUtc);

  const [sharedRes, userRes, cacheRes] = await env.DB.batch([
    sharedLiveStmt,
    userLiveStmt,
    cacheHitsStmt,
  ]);

  const sharedRow = ((sharedRes as { results?: UsageAggRow[] }).results?.[0]) ?? {
    total_count: 0,
    total_neurons: 0,
  };
  const userRow = ((userRes as { results?: UsageAggRow[] }).results?.[0]) ?? {
    total_count: 0,
    total_neurons: 0,
  };
  const cacheRow = ((cacheRes as { results?: Array<{ total_count: number | null }> }).results?.[0]) ?? {
    total_count: 0,
  };

  const sharedUsed = Number(sharedRow.total_count ?? 0);
  const estNeuronsUsed = Math.round(Number(sharedRow.total_neurons ?? 0));
  const userUsed = Number(userRow.total_count ?? 0);
  const cacheHitsToday = Number(cacheRow.total_count ?? 0);

  const sharedRemaining = Math.max(0, limits.sharedLimit - sharedUsed);
  const userRemaining = Math.max(0, limits.userLimit - userUsed);

  let degradedReason: DegradedReason = null;
  if (estNeuronsUsed >= limits.estNeuronsLimit) {
    degradedReason = 'neurons_cap';
  } else if (sharedUsed >= limits.sharedLimit) {
    degradedReason = 'shared_cap';
  } else if (options?.actionType === 'chat' && sharedRemaining <= limits.flashcardReserve && limits.sharedLimit > limits.flashcardReserve) {
    // Soft-reserve capacity for flashcards only when shared pool is nearly exhausted
    if (sharedUsed >= limits.sharedLimit - Math.min(limits.flashcardReserve, 10)) {
      degradedReason = 'shared_cap';
    }
  } else if (clientId && userUsed >= limits.userLimit) {
    degradedReason = 'user_cap';
  }

  return {
    dateUtc,
    resetsAtUtc,
    accuracy: 'estimated',
    userLimit: limits.userLimit,
    userUsed,
    userRemaining,
    sharedLimit: limits.sharedLimit,
    sharedUsed,
    sharedRemaining,
    estNeuronsUsed,
    estNeuronsLimit: limits.estNeuronsLimit,
    flashcardReserve: limits.flashcardReserve,
    cacheHitsToday,
    degradedReason,
  };
}

export async function recordAiUsage(
  env: Env,
  params: {
    clientId: string | null;
    actionType: AiActionType;
    source: AiReplySource;
    estNeurons: number;
    nowMs?: number;
  },
): Promise<void> {
  const { dateUtc } = getUtcDayBounds(params.nowMs);
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
  const effectiveClient = params.clientId ?? '_shared';

  await env.DB.prepare(`
    INSERT INTO ai_usage_daily (date_utc, client_id, action_type, source, count, est_neurons, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(date_utc, client_id, action_type, source) DO UPDATE SET
      count = count + 1,
      est_neurons = est_neurons + excluded.est_neurons,
      updated_at = excluded.updated_at
  `)
    .bind(dateUtc, effectiveClient, params.actionType, params.source, params.estNeurons, nowIso)
    .run();
}

export async function getCachedQaReply(
  env: Env,
  paperId: string,
  version: number,
  presetKey: PresetKey,
): Promise<{ reply: string; model: string } | null> {
  if (!isQaCacheEnabled(env)) return null;
  const row = await env.DB.prepare(
    'SELECT reply, model FROM qa_cache WHERE paper_id = ? AND version = ? AND preset_key = ?',
  )
    .bind(paperId, version, presetKey)
    .first<{ reply: string; model: string }>();
  return row ?? null;
}

export async function incrementQaCacheHit(
  env: Env,
  paperId: string,
  version: number,
  presetKey: PresetKey,
): Promise<void> {
  await env.DB.prepare(
    'UPDATE qa_cache SET hit_count = hit_count + 1 WHERE paper_id = ? AND version = ? AND preset_key = ?',
  )
    .bind(paperId, version, presetKey)
    .run();
}

export async function saveCachedQaReply(
  env: Env,
  paperId: string,
  version: number,
  presetKey: PresetKey,
  reply: string,
  model: string,
): Promise<void> {
  if (!isQaCacheEnabled(env)) return;
  await env.DB.prepare(`
    INSERT INTO qa_cache (paper_id, version, preset_key, reply, model, hit_count, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?)
    ON CONFLICT(paper_id, version, preset_key) DO UPDATE SET
      reply = excluded.reply,
      model = excluded.model,
      created_at = excluded.created_at
  `)
    .bind(paperId, version, presetKey, reply, model, new Date().toISOString())
    .run();
}

export async function loadCachedPresetKeysMap(
  env: Env,
  paperIds: string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!isQaCacheEnabled(env) || paperIds.length === 0) return out;
  const res = await env.DB.prepare(
    'SELECT paper_id, version, preset_key FROM qa_cache',
  ).all<{ paper_id: string; version: number; preset_key: string }>();
  const wanted = new Set(paperIds);
  for (const row of res.results ?? []) {
    if (!wanted.has(row.paper_id)) continue;
    const key = `${row.paper_id}@${row.version}`;
    const list = out.get(key) ?? [];
    list.push(row.preset_key);
    out.set(key, list);
  }
  return out;
}
