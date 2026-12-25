export interface PaperFlashcard {
  tldr: string;
  problem: string | null;
  approach: string | null;
  key_finding: string;
  limitations: string | null;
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

export interface SavedQaItem {
  id: string;
  paperId: string;
  paperTitle?: string | null;
  arxivId?: string | null;
  question: string;
  answer: string;
  source?: string | null;
  createdAt: string;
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

export type FeedbackOrInteractionAction =
  | 'star'
  | 'view'
  | 'skip'
  | 'ai_ask'
  | 'flashcard_open'
  | 'pdf_open'
  | 'html_open'
  | 'bibtex_copy'
  | 'quick_pass'
  | 'more_like_this';

export interface Paper {
  id: string;
  arxivId: string;
  category: string;
  categories?: string[];
  publishedDate: string;
  publishedAt?: string;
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
  recommendationScore?: number;
  recommendationReason?: string | null;
  matchedCategory?: string | null;
  isExplore?: boolean;
  scoreBreakdown?: ScoreBreakdown;
  isStarred?: boolean;
  isSkipped?: boolean;
}

export interface UserProfile {
  id: string;
  name: string;
  initial: string;
}

export const USER_PROFILES: readonly UserProfile[] = [
  { id: 'demo-reader', name: 'Reader', initial: 'R' },
] as const;

export interface UserPreferences {
  categories: string[];
  keywords: string[];
}

export type DegradedReason = 'user_cap' | 'shared_cap' | 'neurons_cap' | null;
export type AiReplySource = 'live' | 'qa_cache' | 'flashcard_reuse' | 'flashcard_cache' | 'error';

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

export interface RemotePapersResponse {
  papers: Paper[];
  personalized: boolean;
  preferences: UserPreferences;
  starredIds: string[];
  skippedIds: string[];
  reviewedToday: number;
  totalPool: number;
  quota: QuotaSnapshot | null;
}

export type ChatMessageKind = 'message' | 'error' | 'abstained' | 'cancelled';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  kind?: ChatMessageKind;
  source?: AiReplySource;
  costCredits?: number;
  grounding?: GroundingReport | null;
  retryQuestion?: string;
  errorStatus?: number;
}

export type FeedFilter = 'feed' | 'favorites';
export type ContentTab = 'abstract' | 'flashcard';
export type ThemeMode = 'light' | 'dark';
