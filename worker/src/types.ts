export interface Env {
  DB: D1Database;
  AI: Ai;
  AI_MODEL: string;
  AI_MODEL_CHAT?: string;
  AI_MODEL_FLASHCARD?: string;
  ALLOWED_ORIGINS?: string;
  ALLOW_VERCEL_PREVIEWS?: string;
  ALLOW_LOCALHOST?: string;
  STRICT_CANONICAL_PAPER?: string;
  ENABLE_RATE_LIMIT?: string;
  ENABLE_QUOTA_CAPS?: string;
  ENABLE_QA_CACHE?: string;
  ENABLE_FLASHCARD_REUSE?: string;
  ENABLE_RECSYS_V2?: string;
  ENABLE_SSE?: string;
  ENABLE_SENTENCE_GROUNDING?: string;
  ENABLE_SAVED_QA?: string;
  ENABLE_EMBEDDINGS?: string;
  ENABLE_HYBRID_RANK?: string;
  ENABLE_MOMENTUM_SYNC?: string;
  EMBED_MODEL?: string;
  EMBED_BATCH_LIMIT?: string;
  USER_DAILY_LIMIT?: string;
  SHARED_SOFT_LIMIT?: string;
  FLASHCARD_RESERVE?: string;
  EST_NEURONS_SOFT_LIMIT?: string;
  INGEST_SECRET?: string;
}

export type AiActionType = 'chat' | 'flashcard';
export type AiReplySource = 'live' | 'qa_cache' | 'flashcard_reuse' | 'flashcard_cache' | 'error';
export type DegradedReason = 'user_cap' | 'shared_cap' | 'neurons_cap' | null;

export interface QuotaSnapshot {
  dateUtc: string;
  resetsAtUtc: string;
  accuracy: 'estimated';
  userLimit: number;
  userUsed: number;
  userRemaining: number;
  sharedLimit: number;
  sharedUsed: number;
  sharedRemaining: number;
  estNeuronsUsed: number;
  estNeuronsLimit: number;
  flashcardReserve: number;
  cacheHitsToday: number;
  degradedReason: DegradedReason;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<Array<{ success: boolean }>>;
}

export interface Ai {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface ScheduledController {
  cron: string;
  scheduledTime: number;
}

export interface PaperFlashcard {
  tldr: string;
  problem: string | null;
  approach: string | null;
  key_finding: string;
  limitations: string | null;
}

export interface PaperRow {
  id: string;
  arxiv_id: string;
  version: number;
  category: string;
  categories_json: string;
  title: string;
  authors: string;
  authors_json?: string | null;
  abstract: string;
  published_at: string;
  updated_at: string;
  fetched_at: string;
  fc_version: number | null;
  fc_tldr: string | null;
  fc_problem: string | null;
  fc_approach: string | null;
  fc_key_finding: string | null;
  fc_limitations: string | null;
}

export interface ParsedArxivPaper {
  id: string;
  arxivId: string;
  version: number;
  category: string;
  categories: string[];
  title: string;
  authors: string;
  authorsJson?: string[];
  abstract: string;
  publishedAt: string;
  updatedAt: string;
}

export interface ScoreBreakdown {
  topic: number;
  similarity: number;
  semantic?: number;
  momentum?: number;
  author: number;
  recency: number;
  negative: number;
  interaction: number;
}

export interface GroundingReport {
  status: 'verified' | 'caution';
  sentenceCount: number;
  validCitations: number[];
  invalidCitations: number[];
  checkedNumbers: number;
  unverifiedNumbers: string[];
  lexicalOverlap: number;
}

export interface ApiPaper {
  id: string;
  arxivId: string;
  category: string;
  categories: string[];
  publishedDate: string;
  publishedAt: string;
  title: string;
  authors: string;
  abstract: string[];
  highlights: {
    summary: string;
    math: string;
    limitations: string;
  };
  flashcard: PaperFlashcard | null;
  flashcardGrounding?: GroundingReport | null;
  hasFlashcard?: boolean;
  cachedPresetKeys?: string[];
  hasHtml?: boolean | null;
  momentumScore?: number | null;
  hfUpvotes?: number | null;
  recommendationScore: number;
  recommendationReason: string | null;
  matchedCategory?: string | null;
  isExplore?: boolean;
  scoreBreakdown?: ScoreBreakdown;
  isStarred: boolean;
  isSkipped: boolean;
}

export interface UserPreferences {
  categories: string[];
  keywords: string[];
  mutedKeywords?: string[];
}

export type FeedbackAction = 'star' | 'view' | 'skip';
export type InteractionAction =
  | 'ai_ask'
  | 'flashcard_open'
  | 'pdf_open'
  | 'html_open'
  | 'bibtex_copy'
  | 'quick_pass'
  | 'more_like_this';

export interface InteractionSignal {
  paperId: string;
  action: InteractionAction;
  updatedAt: string;
  weightHint?: number | null;
}
