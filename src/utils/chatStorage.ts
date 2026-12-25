import type { ChatMessage } from '../types/paper';

export function chatStorageKey(profileId: string): string {
  return `arxiv-feed:${profileId}:chats:v1`;
}

export function isErrorChatMessage(msg: ChatMessage): boolean {
  return msg.kind === 'error' || msg.id.startsWith('e-');
}

export function isCancelledChatMessage(msg: ChatMessage): boolean {
  return msg.kind === 'cancelled';
}

export function filterSendableHistory(messages: ChatMessage[]): ChatMessage[] {
  return messages.filter((msg) => !isErrorChatMessage(msg) && !isCancelledChatMessage(msg));
}

const VALID_KINDS = new Set<NonNullable<ChatMessage['kind']>>([
  'message',
  'error',
  'abstained',
  'cancelled',
]);

function normalizeChatMessage(raw: unknown): ChatMessage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.id !== 'string' || !candidate.id) return null;
  if (candidate.role !== 'user' && candidate.role !== 'assistant') return null;
  if (typeof candidate.content !== 'string') return null;

  const rawKind =
    typeof candidate.kind === 'string' &&
    VALID_KINDS.has(candidate.kind as NonNullable<ChatMessage['kind']>)
      ? (candidate.kind as NonNullable<ChatMessage['kind']>)
      : undefined;

  // Migrate legacy error messages in-memory on read without mutating storage keys.
  const kind: ChatMessage['kind'] =
    rawKind ?? (candidate.id.startsWith('e-') ? 'error' : undefined);

  const msg: ChatMessage = {
    id: candidate.id,
    role: candidate.role,
    content: candidate.content,
  };

  if (kind) msg.kind = kind;
  if (typeof candidate.retryQuestion === 'string' && candidate.retryQuestion.trim()) {
    msg.retryQuestion = candidate.retryQuestion;
  }
  if (typeof candidate.errorStatus === 'number' && Number.isFinite(candidate.errorStatus)) {
    msg.errorStatus = candidate.errorStatus;
  }

  return msg;
}

export function migrateChatThread(rawThread: unknown): ChatMessage[] {
  if (!Array.isArray(rawThread)) return [];
  const normalized: ChatMessage[] = [];
  for (const item of rawThread) {
    const msg = normalizeChatMessage(item);
    if (msg) normalized.push(msg);
  }
  return normalized;
}

export function loadChatsFromStorage(
  profileId: string,
  fallback: Record<string, ChatMessage[]>,
): Record<string, ChatMessage[]> {
  try {
    const raw = window.localStorage.getItem(chatStorageKey(profileId));
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return fallback;
    }

    const result: Record<string, ChatMessage[]> = {};
    for (const [paperId, thread] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof paperId !== 'string' || !paperId) continue;
      if (!Array.isArray(thread)) continue;
      result[paperId] = migrateChatThread(thread);
    }
    return result;
  } catch {
    return fallback;
  }
}

export function saveChatsToStorage(
  profileId: string,
  chatsByPaper: Record<string, ChatMessage[]>,
): boolean {
  try {
    window.localStorage.setItem(chatStorageKey(profileId), JSON.stringify(chatsByPaper));
    return true;
  } catch (error) {
    const isQuotaError =
      error instanceof DOMException &&
      (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED');
    if (isQuotaError) {
      console.warn(
        `Unable to save chat history for "${profileId}": browser localStorage quota exceeded.`,
      );
    }
    return false;
  }
}
