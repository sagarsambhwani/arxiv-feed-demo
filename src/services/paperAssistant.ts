import type {
  AiReplySource,
  ChatMessage,
  FeedbackOrInteractionAction,
  GroundingReport,
  Paper,
  PaperFlashcard,
  QuotaSnapshot,
  RemotePapersResponse,
  SavedQaItem,
  UserPreferences,
} from '../types/paper';
import { filterSendableHistory } from '../utils/chatStorage';

const AI_API_URL = (import.meta.env.VITE_AI_API_URL as string | undefined)?.trim() ?? '';
const REQUEST_TIMEOUT_MS = 30_000;

export const hasRemoteBackend = Boolean(AI_API_URL);

export class ApiError extends Error {
  status?: number;
  code?: string;
  retryAfterSec?: number;
  quota?: QuotaSnapshot | null;

  constructor(
    message: string,
    options?: {
      status?: number;
      code?: string;
      retryAfterSec?: number;
      quota?: QuotaSnapshot | null;
    },
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = options?.status;
    this.code = options?.code;
    this.retryAfterSec = options?.retryAfterSec;
    this.quota = options?.quota ?? null;
  }
}

function parseQuota(raw: unknown): QuotaSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const q = raw as Partial<QuotaSnapshot>;
  if (
    typeof q.userLimit !== 'number' ||
    typeof q.userRemaining !== 'number' ||
    typeof q.sharedLimit !== 'number' ||
    typeof q.sharedRemaining !== 'number' ||
    typeof q.resetsAtUtc !== 'string'
  ) {
    return null;
  }
  return {
    dateUtc: typeof q.dateUtc === 'string' ? q.dateUtc : '',
    resetsAtUtc: q.resetsAtUtc,
    accuracy: 'estimated',
    userLimit: q.userLimit,
    userUsed: typeof q.userUsed === 'number' ? q.userUsed : Math.max(0, q.userLimit - q.userRemaining),
    userRemaining: q.userRemaining,
    sharedLimit: q.sharedLimit,
    sharedUsed:
      typeof q.sharedUsed === 'number' ? q.sharedUsed : Math.max(0, q.sharedLimit - q.sharedRemaining),
    sharedRemaining: q.sharedRemaining,
    estNeuronsUsed: typeof q.estNeuronsUsed === 'number' ? q.estNeuronsUsed : 0,
    estNeuronsLimit: typeof q.estNeuronsLimit === 'number' ? q.estNeuronsLimit : 8000,
    flashcardReserve: typeof q.flashcardReserve === 'number' ? q.flashcardReserve : 20,
    cacheHitsToday: typeof q.cacheHitsToday === 'number' ? q.cacheHitsToday : 0,
    degradedReason:
      q.degradedReason === 'user_cap' ||
      q.degradedReason === 'shared_cap' ||
      q.degradedReason === 'neurons_cap'
        ? q.degradedReason
        : null,
  };
}

async function parseApiError(response: Response, fallbackPrefix: string): Promise<ApiError> {
  let serverMessage: string | null = null;
  let code: string | undefined;
  let retryAfterSec: number | undefined;
  let quota: QuotaSnapshot | null = null;

  try {
    const body = (await response.json()) as {
      error?: unknown;
      message?: unknown;
      code?: unknown;
      retryAfterSec?: unknown;
      quota?: unknown;
    };
    if (typeof body.error === 'string' && body.error.trim()) {
      serverMessage = body.error.trim();
    } else if (typeof body.message === 'string' && body.message.trim()) {
      serverMessage = body.message.trim();
    }
    if (typeof body.code === 'string' && body.code.trim()) {
      code = body.code.trim();
    }
    if (typeof body.retryAfterSec === 'number' && Number.isFinite(body.retryAfterSec)) {
      retryAfterSec = body.retryAfterSec;
    }
    quota = parseQuota(body.quota);
  } catch {
    // Non-JSON response body
  }

  let message = serverMessage;
  if (!message) {
    if (response.status === 429) {
      message = 'Rate limit or daily AI limit reached. Please wait a moment and retry.';
    } else if (response.status === 404) {
      message = 'This paper is not available on the server yet.';
    } else if (response.status === 413) {
      message = 'Request payload is too large. Please shorten your question.';
    } else if (response.status === 502 || response.status === 503) {
      message = 'AI service is temporarily unavailable. Please try again shortly.';
    } else {
      message = `${fallbackPrefix} (${response.status})`;
    }
  }

  return new ApiError(message, { status: response.status, code, retryAfterSec, quota });
}

function createAbortError(): DOMException {
  return new DOMException('Request aborted', 'AbortError');
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const timeoutController = new AbortController();
  let timedOut = false;

  const timeoutId = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, REQUEST_TIMEOUT_MS);

  const onExternalAbort = () => timeoutController.abort();
  if (externalSignal?.aborted) {
    clearTimeout(timeoutId);
    throw createAbortError();
  }
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    return await fetch(url, { ...init, signal: timeoutController.signal });
  } catch (error) {
    if (timedOut) {
      throw new ApiError('Request timed out. Please try again.', { code: 'timeout' });
    }
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new ApiError('You appear to be offline. Reconnect and try again.', {
        code: 'offline',
      });
    }
    if (error instanceof TypeError) {
      throw new ApiError('Network error. Check your connection and try again.', {
        code: 'network_error',
      });
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

const DEMO_CACHED_ANSWERS: Record<
  string,
  Record<string, { reply: string; source: AiReplySource; presetKey: string }>
> = {
  '2612.29408': {
    'summarize paper': {
      presetKey: 'summarize',
      source: 'flashcard_reuse',
      reply: [
        '**TL;DR:** AutoCV-Bench evaluates frontier models on autonomously engineering deployable computer vision systems across **46** application-level problems in **6** domains.',
        '- **Problem:** Direct visual inference by frontier models is unreliable on precision-demanding tasks and costly at scale.',
        '- **Approach:** Tests **4** frontier models as an **Independent CV Agent** (end-to-end engineering) and as a **CV Expert** guiding a fixed coding agent, each with a human expert reference and compute budget.',
        '- **Key finding:** Models surpass the coding-agent baseline and reach human references on average; delegation lifts scores from **68.9** to **69.5** at **59%** lower token cost.',
        '- **Limitations:** Hidden shifts, noisy labels, and trained multi-model pipelines remain hard.',
      ].join('\n'),
    },
    'key contribution': {
      presetKey: 'key_contribution',
      source: 'qa_cache',
      reply: [
        'Shifts frontier models from *direct visual predictors* to **autonomous computer vision engineers** that inspect data, masks, and error overlays to build dedicated vision pipelines.',
        '- Introduces **AutoCV-Bench** (**46** real-world CV problems across **6** domains with human expert references and compute budgets).',
        '- Shows setting-dependent leaders: **Claude Fable 5.2** leads Independent CV Agent, while **Gemini 4 Neon** leads CV Expert (**68.9 → 69.5**, **59%** fewer tokens).',
      ].join('\n'),
    },
    limitations: {
      presetKey: 'limitations',
      source: 'qa_cache',
      reply: [
        'Even though **75%** of lower-performing runs select a suitable specialist family, performance hinges on problem formulation, visual representations, spatial decomposition, and adaptation.',
        'Persistent gaps noted in the abstract:',
        '- **Hidden shifts**',
        '- **Noisy labels**',
        '- **Trained multi-model pipelines**',
        '',
        '*Check the PDF/HTML links for full failure modes and ablations.*',
      ].join('\n'),
    },
  },
};

export function hasDemoCachedAnswer(paperId: string, prompt: string): boolean {
  return Boolean(DEMO_CACHED_ANSWERS[paperId]?.[prompt.trim().toLowerCase()]);
}

function formatGroundingNote(paper: Paper): string {
  const g = paper.flashcardGrounding;
  if (!g) return '\n\n*Demo mode — static snapshot grounded in this paper’s abstract.*';
  const numPart =
    g.checkedNumbers > 0
      ? g.unverifiedNumbers.length === 0
        ? `${g.checkedNumbers}/${g.checkedNumbers} numbers verified`
        : `${g.checkedNumbers - g.unverifiedNumbers.length}/${g.checkedNumbers} numbers verified (check: ${g.unverifiedNumbers.join(', ')})`
      : 'no numeric claims flagged';
  return `\n\n*Demo mode — static snapshot · Grounding: ${g.status}, ${numPart}, ${Math.round(g.lexicalOverlap * 100)}% abstract overlap.*`;
}

function buildLocalAnswer(paper: Paper, question: string): string {
  const q = question.toLowerCase();
  const fc = paper.flashcard;
  const fullAbstract = paper.abstract.join(' ');
  const note = formatGroundingNote(paper);

  if (q.includes('summar') || q.includes('tldr') || q.includes('about') || q.includes('main')) {
    if (fc) {
      const parts = [
        `**TL;DR:** ${fc.tldr}`,
        fc.problem ? `- **Problem:** ${fc.problem}` : null,
        fc.approach ? `- **Approach:** ${fc.approach}` : null,
        `- **Key finding:** ${fc.key_finding}`,
        fc.limitations ? `- **Limitations:** ${fc.limitations}` : null,
      ].filter(Boolean);
      return `${parts.join('\n')}${note}`;
    }
    return `**Summary (from abstract):** ${paper.highlights.summary || fullAbstract.slice(0, 420)}${note}`;
  }

  if (q.includes('contribution') || q.includes('approach') || q.includes('method')) {
    if (fc) {
      const parts = [
        fc.approach ? `**Approach:** ${fc.approach}` : null,
        `**Key finding:** ${fc.key_finding}`,
      ].filter(Boolean);
      return `${parts.join('\n\n')}${note}`;
    }
    return `${paper.highlights.summary || paper.abstract[0] || ''}${note}`;
  }

  if (
    q.includes('math') ||
    q.includes('equation') ||
    q.includes('formula') ||
    q.includes('attention') ||
    q.includes('loss')
  ) {
    const body = paper.highlights.math || paper.abstract[0] || 'No explicit equation appears in the abstract.';
    return `**Method & math (abstract-only):** ${body}${note}`;
  }

  if (
    q.includes('limit') ||
    q.includes('weakness') ||
    q.includes('drawback') ||
    q.includes('open question') ||
    q.includes('problem')
  ) {
    if (q.includes('open question')) {
      const lim = fc?.limitations || paper.highlights.limitations;
      return `**Open questions & gaps (abstract-only):** ${lim || 'The abstract does not list explicit open questions; inspect the full PDF/HTML for ablations and failure modes.'}${note}`;
    }
    const lim = fc?.limitations || paper.highlights.limitations || 'Not explicitly stated in the abstract.';
    return `**Limitations (abstract-only):** ${lim}${note}`;
  }

  if (q.includes('baseline') || q.includes('compare')) {
    const text = fc?.key_finding || paper.highlights.summary || paper.abstract[paper.abstract.length - 1] || '';
    return `**Reported comparison (abstract-only):** ${text}\n\nCheck the full paper (PDF/HTML links) for complete baseline tables and experimental setups.${note}`;
  }

  if (q.includes('who should read') || q.includes('audience')) {
    const cats = (paper.categories && paper.categories.length > 0 ? paper.categories : [paper.category]).join(', ');
    const focus = fc?.tldr || paper.highlights.summary || paper.title;
    return `**Suggested readers:** Researchers and practitioners following **${cats}** interested in: ${focus}${note}`;
  }

  if (q.includes('author') || q.includes('who')) {
    return `**${paper.title}** (\`${paper.arxivId}\`, \`${paper.category}\`) is authored by ${paper.authors}.${note}`;
  }

  const fallbackLead = fc?.tldr || paper.highlights.summary || paper.abstract[0] || '';
  const extra = fc?.key_finding ? `\n\n- **Key finding:** ${fc.key_finding}` : '';
  return `Based on **${paper.title}** (\`${paper.arxivId}\`): ${fallbackLead}${extra}${note}`;
}

export async function fetchRemotePapers(
  category: string,
  options?: {
    clientId?: string;
    starredIds?: string[];
    favoritesOnly?: boolean;
    signal?: AbortSignal;
  },
): Promise<RemotePapersResponse | null> {
  if (!AI_API_URL) return null;
  const base = AI_API_URL.replace(/\/+$/, '');
  const params = new URLSearchParams();
  if (category && category !== 'all') params.set('category', category);
  if (options?.clientId) params.set('clientId', options.clientId);
  if (options?.favoritesOnly) params.set('favoritesOnly', 'true');
  if (options?.starredIds && options.starredIds.length > 0) {
    params.set('starred', options.starredIds.slice(0, 50).join(','));
  }
  const query = params.toString();
  const response = await fetchWithTimeout(
    `${base}/api/papers${query ? `?${query}` : ''}`,
    { method: 'GET' },
    options?.signal,
  );

  if (!response.ok) {
    throw await parseApiError(response, 'Papers API error');
  }

  const data = (await response.json()) as Partial<RemotePapersResponse>;
  if (!Array.isArray(data.papers)) {
    throw new Error('Papers API returned an invalid payload.');
  }

  return {
    papers: data.papers,
    personalized: Boolean(data.personalized),
    preferences: {
      categories: Array.isArray(data.preferences?.categories) ? data.preferences.categories : [],
      keywords: Array.isArray(data.preferences?.keywords) ? data.preferences.keywords : [],
    },
    starredIds: Array.isArray(data.starredIds) ? data.starredIds : [],
    skippedIds: Array.isArray(data.skippedIds) ? data.skippedIds : [],
    reviewedToday: typeof data.reviewedToday === 'number' ? data.reviewedToday : 0,
    totalPool: typeof data.totalPool === 'number' ? data.totalPool : data.papers.length,
    quota: parseQuota(data.quota),
  };
}

export async function saveUserPreferences(
  clientId: string,
  displayName: string,
  preferences: UserPreferences,
): Promise<UserPreferences> {
  if (!AI_API_URL) return preferences;
  const base = AI_API_URL.replace(/\/+$/, '');
  const response = await fetchWithTimeout(`${base}/api/preferences`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId,
      displayName,
      categories: preferences.categories,
      keywords: preferences.keywords,
    }),
  });
  if (!response.ok) {
    throw await parseApiError(response, 'Preferences API error');
  }
  const data = (await response.json()) as Partial<UserPreferences>;
  return {
    categories: Array.isArray(data.categories) ? data.categories : preferences.categories,
    keywords: Array.isArray(data.keywords) ? data.keywords : preferences.keywords,
  };
}

export async function sendPaperFeedback(
  clientId: string,
  paperId: string,
  action: FeedbackOrInteractionAction,
  active = true,
): Promise<void> {
  if (!AI_API_URL) return;
  const base = AI_API_URL.replace(/\/+$/, '');
  await fetchWithTimeout(`${base}/api/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId, paperId, action, active }),
  });
}

export interface FlashcardResult {
  flashcard: PaperFlashcard;
  grounding: GroundingReport | null;
  quota: QuotaSnapshot | null;
}

export async function generatePaperFlashcard(
  paper: Paper,
  options?: { clientId?: string; signal?: AbortSignal },
): Promise<FlashcardResult> {
  if (AI_API_URL) {
    const base = AI_API_URL.replace(/\/+$/, '');
    const response = await fetchWithTimeout(
      `${base}/api/flashcard/${encodeURIComponent(paper.id)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: options?.clientId,
          arxivId: paper.arxivId,
          title: paper.title,
          abstract: paper.abstract.join('\n\n'),
        }),
      },
      options?.signal,
    );

    if (response.status === 429) {
      const apiErr = await parseApiError(response, 'Flashcard API error');
      throw new ApiError(
        apiErr.message ||
          'Daily AI limit reached (resets at 00:00 UTC). The full Abstract is still available.',
        {
          status: 429,
          code: apiErr.code,
          retryAfterSec: apiErr.retryAfterSec,
          quota: apiErr.quota,
        },
      );
    }

    if (!response.ok) {
      throw await parseApiError(response, 'Flashcard API error');
    }

    const data = (await response.json()) as {
      flashcard?: Partial<PaperFlashcard>;
      grounding?: GroundingReport | null;
      quota?: unknown;
    };
    const fc = data.flashcard;
    if (
      !fc ||
      typeof fc.tldr !== 'string' ||
      !fc.tldr.trim() ||
      typeof fc.key_finding !== 'string' ||
      !fc.key_finding.trim()
    ) {
      throw new Error('Flashcard API returned an invalid response payload.');
    }

    return {
      flashcard: {
        tldr: fc.tldr.trim(),
        problem: typeof fc.problem === 'string' && fc.problem.trim() ? fc.problem.trim() : null,
        approach: typeof fc.approach === 'string' && fc.approach.trim() ? fc.approach.trim() : null,
        key_finding: fc.key_finding.trim(),
        limitations:
          typeof fc.limitations === 'string' && fc.limitations.trim() ? fc.limitations.trim() : null,
      },
      grounding: data.grounding ?? null,
      quota: parseQuota(data.quota),
    };
  }

  await delay(280, options?.signal);
  if (!paper.flashcard) {
    throw new Error('No local flashcard available for this paper.');
  }
  return {
    flashcard: paper.flashcard,
    grounding: paper.flashcardGrounding ?? null,
    quota: null,
  };
}

export interface AssistantReplyResult {
  reply: string;
  source?: AiReplySource;
  presetKey?: string;
  costCredits?: number;
  grounding?: GroundingReport | null;
  quota: QuotaSnapshot | null;
}

export async function askPaperAssistant(
  paper: Paper,
  history: ChatMessage[],
  question: string,
  options?: {
    clientId?: string;
    signal?: AbortSignal;
    onDelta?: (partialReply: string) => void;
  },
): Promise<AssistantReplyResult> {
  if (AI_API_URL) {
    const base = AI_API_URL.replace(/\/+$/, '');
    const sendableHistory = filterSendableHistory(history);
    const response = await fetchWithTimeout(
      `${base}/api/chat`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: options?.clientId,
          paperId: paper.id,
          stream: Boolean(options?.onDelta),
          paper: {
            arxivId: paper.arxivId,
            title: paper.title,
            authors: paper.authors,
            category: paper.category,
            abstract: paper.abstract.join('\n\n'),
          },
          messages: [...sendableHistory, { role: 'user', content: question }].map(
            ({ role, content }) => ({
              role,
              content,
            }),
          ),
        }),
      },
      options?.signal,
    );

    if (!response.ok) {
      throw await parseApiError(response, 'Assistant API error');
    }

    const contentType = response.headers.get('Content-Type') ?? '';
    if (contentType.includes('text/event-stream') && response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let assembled = '';
      let source: AiReplySource | undefined;
      let presetKey: string | undefined;
      let costCredits: number | undefined;
      let grounding: GroundingReport | null = null;
      let quota: QuotaSnapshot | null = null;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';

          for (const frame of frames) {
            let eventName = 'message';
            let dataLine = '';
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
            }
            if (!dataLine) continue;
            try {
              const evt = JSON.parse(dataLine) as Record<string, unknown>;
              if (eventName === 'delta' && typeof evt.text === 'string') {
                assembled += evt.text;
                options?.onDelta?.(assembled);
              } else if (eventName === 'done' || eventName === 'meta') {
                if (typeof evt.reply === 'string' && !assembled) assembled = evt.reply;
                if (
                  evt.source === 'live' ||
                  evt.source === 'qa_cache' ||
                  evt.source === 'flashcard_reuse' ||
                  evt.source === 'flashcard_cache'
                ) {
                  source = evt.source;
                }
                if (typeof evt.presetKey === 'string') presetKey = evt.presetKey;
                if (typeof evt.lastCallCostCredits === 'number') {
                  costCredits = evt.lastCallCostCredits;
                }
                if (evt.grounding && typeof evt.grounding === 'object') {
                  grounding = evt.grounding as GroundingReport;
                }
                if (evt.quota) quota = parseQuota(evt.quota);
              }
            } catch {
              // Ignore malformed SSE frame
            }
          }
        }
      } finally {
        reader.releaseLock();
      }

      if (!assembled.trim()) {
        throw new Error('Assistant API returned an empty stream.');
      }
      return { reply: assembled, source, presetKey, costCredits, grounding, quota };
    }

    const data = (await response.json()) as {
      reply?: unknown;
      message?: unknown;
      source?: unknown;
      presetKey?: unknown;
      lastCallCostCredits?: unknown;
      grounding?: GroundingReport | null;
      quota?: unknown;
    };
    const reply =
      typeof data.reply === 'string' && data.reply.trim()
        ? data.reply
        : typeof data.message === 'string' && data.message.trim()
          ? data.message
          : null;

    if (!reply) {
      throw new Error('Assistant API returned an invalid response payload.');
    }

    const source =
      data.source === 'live' ||
      data.source === 'qa_cache' ||
      data.source === 'flashcard_reuse' ||
      data.source === 'flashcard_cache'
        ? data.source
        : undefined;

    return {
      reply,
      source,
      presetKey: typeof data.presetKey === 'string' ? data.presetKey : undefined,
      costCredits:
        typeof data.lastCallCostCredits === 'number' ? data.lastCallCostCredits : undefined,
      grounding: data.grounding ?? null,
      quota: parseQuota(data.quota),
    };
  }

  const cached = DEMO_CACHED_ANSWERS[paper.id]?.[question.trim().toLowerCase()];
  if (cached) {
    return {
      reply: cached.reply,
      source: cached.source,
      presetKey: cached.presetKey,
      costCredits: 0,
      grounding: paper.flashcardGrounding ?? null,
      quota: null,
    };
  }

  await delay(260, options?.signal);
  return {
    reply: buildLocalAnswer(paper, question),
    source: paper.flashcard && question.toLowerCase().includes('summar') ? 'flashcard_reuse' : undefined,
    grounding: paper.flashcardGrounding ?? null,
    quota: null,
  };
}

export async function submitTrustFeedback(params: {
  clientId: string;
  paperId: string;
  targetType: 'flashcard' | 'chat';
  rating: 1 | -1;
  reason?: string;
  snippet?: string;
}): Promise<void> {
  if (!AI_API_URL) return;
  const base = AI_API_URL.replace(/\/+$/, '');
  await fetchWithTimeout(`${base}/api/trust/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
}

export async function fetchSavedQa(clientId: string): Promise<SavedQaItem[]> {
  if (!AI_API_URL) return [];
  const base = AI_API_URL.replace(/\/+$/, '');
  const res = await fetchWithTimeout(`${base}/api/saved-qa?clientId=${encodeURIComponent(clientId)}`, {
    method: 'GET',
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { items?: SavedQaItem[] };
  return Array.isArray(data.items) ? data.items : [];
}

export async function saveQaItem(params: {
  clientId: string;
  paperId: string;
  question: string;
  answer: string;
  source?: string | null;
}): Promise<{ id: string; createdAt: string } | null> {
  if (!AI_API_URL) return null;
  const base = AI_API_URL.replace(/\/+$/, '');
  const res = await fetchWithTimeout(`${base}/api/saved-qa`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { id?: string; createdAt?: string };
  return data.id && data.createdAt ? { id: data.id, createdAt: data.createdAt } : null;
}

export async function deleteSavedQaItem(clientId: string, id: string): Promise<void> {
  if (!AI_API_URL) return;
  const base = AI_API_URL.replace(/\/+$/, '');
  await fetchWithTimeout(
    `${base}/api/saved-qa/${encodeURIComponent(id)}?clientId=${encodeURIComponent(clientId)}`,
    { method: 'DELETE' },
  );
}
