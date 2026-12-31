import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { hasDemoCachedAnswer, hasRemoteBackend } from '../services/paperAssistant';
import type { ChatMessage, Paper, QuotaSnapshot, SavedQaItem } from '../types/paper';
import { isCancelledChatMessage, isErrorChatMessage } from '../utils/chatStorage';
import {
  ArrowUpIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  ExpandIcon,
  PaperStackIcon,
  PlusIcon,
  RefreshIcon,
  ShrinkIcon,
  StopIcon,
} from './Icons';
import { MarkdownText } from './MarkdownText';
import { QuotaPill } from './QuotaPill';

interface PaperAssistantProps {
  paper: Paper | null;
  profileName: string;
  messages: ChatMessage[];
  savedQa: SavedQaItem[];
  hasFlashcard: boolean;
  quota: QuotaSnapshot | null;
  effectiveRemaining: number | null;
  isQuotaWarning: boolean;
  isQuotaDepleted: boolean;
  resetsIn: string;
  isLoading: boolean;
  isExpanded?: boolean;
  isMobile: boolean;
  inert?: boolean;
  closeButtonRef: RefObject<HTMLButtonElement | null>;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  restoreFocusRef?: RefObject<HTMLButtonElement | null>;
  onSendQuestion: (question: string) => void;
  onRetry?: (question: string) => void;
  onStop: () => void;
  onNewThread: () => void;
  onToggleExpand?: () => void;
  onSaveQa?: (question: string, answer: string, source?: string | null) => void;
  onDeleteSavedQa?: (id: string) => void;
  onTrustFeedback?: (
    paperId: string,
    targetType: 'flashcard' | 'chat',
    rating: 1 | -1,
    reason?: string,
    snippet?: string,
  ) => void;
  onClose: () => void;
  onAnnounce?: (message: string) => void;
}

const MATH_HINT_RE = /\b(?:equation|theorem|proof|bound|algorithm|loss|objective|gradient|optimization|matrix|variational|diffusion|probability|stochastic|convergence|complexity|formula|derivation)s?\b/i;

const PROMPT_TO_PRESET_KEY: Record<string, string> = {
  'Summarize paper': 'summarize',
  'Explain math': 'explain_math',
  Limitations: 'limitations',
  'Key contribution': 'key_contribution',
  'Compare baselines': 'compare_baselines',
  'Who should read this?': 'who_should_read',
};

export function PaperAssistant({
  paper,
  profileName,
  messages,
  savedQa,
  hasFlashcard,
  quota,
  effectiveRemaining,
  isQuotaWarning,
  isQuotaDepleted,
  resetsIn,
  isLoading,
  isExpanded = false,
  isMobile,
  inert = false,
  closeButtonRef,
  inputRef,
  restoreFocusRef,
  onSendQuestion,
  onRetry,
  onStop,
  onNewThread,
  onToggleExpand,
  onSaveQa,
  onDeleteSavedQa,
  onTrustFeedback,
  onClose,
  onAnnounce,
}: PaperAssistantProps) {
  const [draft, setDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showSaved, setShowSaved] = useState(false);
  const [flaggedMsgId, setFlaggedMsgId] = useState<string | null>(null);
  const [ratedMsgIds, setRatedMsgIds] = useState<Record<string, 1 | -1>>({});
  const [savedMsgIds, setSavedMsgIds] = useState<Set<string>>(() => new Set());
  const inputId = useId();
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const localTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasMountedRef = useRef(false);
  const prevPaperIdRef = useRef<string | null>(paper?.id ?? null);

  useFocusTrap(isMobile, panelRef, onClose, {
    initialFocusRef: inputRef,
    restoreFocusRef,
  });

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (prevPaperIdRef.current !== (paper?.id ?? null)) {
      setDraft('');
    }
  }, [paper?.id]);

  // Auto-grow composer up to 112px and snap back to 1 compact line when empty
  useEffect(() => {
    const el = localTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = draft ? `${Math.min(el.scrollHeight, 112)}px` : '';
  }, [draft]);

  useEffect(() => {
    const currentPaperId = paper?.id ?? null;
    const isPaperSwitch = prevPaperIdRef.current !== currentPaperId;
    prevPaperIdRef.current = currentPaperId;

    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    threadEndRef.current?.scrollIntoView({
      behavior: isPaperSwitch || prefersReducedMotion ? 'auto' : 'smooth',
      block: 'end',
    });
  }, [paper?.id, messages.length, isLoading]);

  const suggestedPrompts = useMemo(() => {
    if (!paper) return [];
    const hasMath = MATH_HINT_RE.test(paper.abstract.join(' '));
    if (messages.length === 0) {
      return hasMath
        ? ['Summarize paper', 'Explain math', 'Limitations']
        : ['Summarize paper', 'Key contribution', 'Limitations'];
    }
    return ['Compare baselines', 'Open questions', 'Who should read this?'];
  }, [paper, messages.length]);

  const cachedPresetSet = useMemo(
    () => new Set(paper?.cachedPresetKeys ?? []),
    [paper?.cachedPresetKeys],
  );
  const isTurnOne = messages.length === 0;

  const getPromptBadge = (
    prompt: string,
  ): { label: string; isFree: boolean; isBlocked: boolean } | null => {
    if (!quota || !paper) return null;
    const presetKey = PROMPT_TO_PRESET_KEY[prompt];
    if (isTurnOne && presetKey === 'summarize' && hasFlashcard) {
      return { label: 'Free · flashcard', isFree: true, isBlocked: false };
    }
    if (isTurnOne && presetKey && cachedPresetSet.has(presetKey)) {
      return { label: 'Free · cached', isFree: true, isBlocked: false };
    }
    if (isQuotaDepleted) {
      return { label: 'Limit reached', isFree: false, isBlocked: true };
    }
    return { label: '1 credit', isFree: false, isBlocked: false };
  };

  const trimmed = draft.trim();
  const canSubmit = Boolean(paper && trimmed && !isLoading && !isQuotaDepleted);
  const canStartNewThread = Boolean(paper && (messages.length > 0 || isLoading));

  const handleCopyMessage = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      onAnnounce?.('Reply copied to clipboard');
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedId((current) => (current === id ? null : current));
      }, 1600);
    } catch {
      onAnnounce?.('Unable to copy reply');
    }
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    onSendQuestion(trimmed);
    setDraft('');
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (event.nativeEvent.isComposing) {
        return;
      }
      formRef.current?.requestSubmit();
    }
  };

  const handlePromptClick = (prompt: string) => {
    if (!paper || isLoading) return;
    onSendQuestion(prompt);
  };

  const panel = (
    <aside
      ref={panelRef}
      id="assistant-panel"
      className={`ai-panel ${isMobile ? 'ai-panel--sheet' : ''}`}
      role={isMobile ? 'dialog' : undefined}
      aria-modal={isMobile ? true : undefined}
      aria-labelledby={isMobile ? titleId : undefined}
      aria-label={isMobile ? undefined : 'Paper Assistant'}
      inert={!isMobile && inert ? true : undefined}
      tabIndex={isMobile ? -1 : undefined}
    >
      {isMobile && (
        <div className="sheet-grab-handle" aria-hidden="true">
          <span />
        </div>
      )}

      <div className="ai-header">
        <div className="ai-header-top">
          <div className="ai-header-title-group">
            <PaperStackIcon className="ai-header-icon" width={20} height={20} />
            <h2 id={titleId} className="ai-header-title">
              Paper Assistant
            </h2>
          </div>

          <div className="ai-header-actions">
            {!isMobile && onToggleExpand && (
              <button
                type="button"
                className="icon-btn icon-btn--subtle icon-btn--sm"
                aria-label={isExpanded ? 'Shrink Paper Assistant' : 'Expand Paper Assistant'}
                aria-pressed={isExpanded}
                title={isExpanded ? 'Shrink panel' : 'Expand panel'}
                onClick={onToggleExpand}
              >
                {isExpanded ? <ShrinkIcon width={16} height={16} /> : <ExpandIcon width={16} height={16} />}
              </button>
            )}
            <button
              type="button"
              className="icon-btn icon-btn--subtle icon-btn--sm"
              aria-label="Start new conversation"
              title="New thread"
              disabled={!canStartNewThread}
              onClick={onNewThread}
            >
              <PlusIcon />
            </button>
            <button
              ref={closeButtonRef}
              type="button"
              className="icon-btn icon-btn--subtle icon-btn--sm"
              aria-label="Close Paper Assistant"
              aria-controls="assistant-panel"
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          </div>
        </div>

        <div className="ai-header-meta">
          {!hasRemoteBackend ? (
            <span
              className="ai-header-subtitle"
              title="Offline snapshot using cached flashcards, abstracts, and grounding metadata"
            >
              Static demo · Answers from cached abstract
            </span>
          ) : (
            <span className="ai-scope-badge" title="Answers are grounded strictly in the paper abstract">
              Abstract
            </span>
          )}
          {quota && effectiveRemaining !== null && (
            <QuotaPill
              quota={quota}
              effectiveRemaining={effectiveRemaining}
              isWarning={isQuotaWarning}
              isDepleted={isQuotaDepleted}
              resetsIn={resetsIn}
              profileName={profileName}
            />
          )}
          {savedQa.length > 0 && (
            <button
              type="button"
              className={`saved-toggle-btn ${showSaved ? 'is-active' : ''}`}
              aria-pressed={showSaved}
              onClick={() => setShowSaved((prev) => !prev)}
            >
              Saved ({savedQa.length})
            </button>
          )}
        </div>
      </div>

      {/* Pinned outside role="log" so it stays visible while scrolling and avoids live-region chatter */}
      <div
        className="paper-context-banner"
        title={paper ? `${paper.title} (${paper.arxivId})` : ''}
      >
        <span className="paper-context-text">
          {paper ? paper.title : 'Select a paper to ask questions'}
        </span>
      </div>

      <div className="ai-thread">
        {showSaved && savedQa.length > 0 && (
          <div className="saved-qa-drawer" role="region" aria-label="Saved Q&A bookmarks">
            <div className="saved-qa-head">
              <strong>Saved Q&amp;A ({savedQa.length})</strong>
              <button
                type="button"
                className="trust-btn"
                onClick={() => {
                  const md = savedQa
                    .map(
                      (item) =>
                        `## ${item.paperTitle || item.paperId}\n**Q:** ${item.question}\n\n${item.answer}\n`,
                    )
                    .join('\n---\n\n');
                  void navigator.clipboard.writeText(md);
                  onAnnounce?.('Copied saved Q&A as Markdown');
                }}
              >
                Copy .md
              </button>
            </div>
            {savedQa.slice(0, 12).map((item) => (
              <div key={item.id} className="saved-qa-item">
                <p className="saved-qa-q">{item.question}</p>
                <p className="saved-qa-a">{item.answer.slice(0, 180)}{item.answer.length > 180 ? '…' : ''}</p>
                <div className="saved-qa-meta">
                  <span>{item.paperTitle ? item.paperTitle.slice(0, 32) : item.paperId}</span>
                  {onDeleteSavedQa && (
                    <button
                      type="button"
                      className="trust-btn is-flagged"
                      onClick={() => onDeleteSavedQa(item.id)}
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {messages.length === 0 && paper && !isLoading && !showSaved && (
          <div className="ai-empty-state">
            <p className="ai-empty-intro">Pick a quick question or type your own below:</p>
            <div className="ai-starter-list" role="group" aria-label="Suggested questions">
              {suggestedPrompts.map((prompt) => {
                const badge = getPromptBadge(prompt);
                const isDemoCached = !hasRemoteBackend && hasDemoCachedAnswer(paper.id, prompt);
                return (
                  <button
                    key={prompt}
                    type="button"
                    className="ai-starter-btn"
                    disabled={isLoading || Boolean(badge?.isBlocked)}
                    onClick={() => handlePromptClick(prompt)}
                  >
                    <span>{prompt}</span>
                    {isDemoCached ? (
                      <span className="ai-starter-badge">Cached</span>
                    ) : badge ? (
                      <span
                        className={`chip-cost-badge ${badge.isFree ? 'is-free' : badge.isBlocked ? 'is-blocked' : ''}`}
                      >
                        {badge.label}
                      </span>
                    ) : (
                      <span className="ai-starter-arrow" aria-hidden="true">
                        →
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div
          className="ai-messages-log"
          role="log"
          aria-live="polite"
          aria-busy={isLoading}
          aria-label="Paper Q&A messages"
        >
          {messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="user-message">
                  <p>{msg.content}</p>
                </div>
              );
            }

            if (isErrorChatMessage(msg)) {
              return (
                <div key={msg.id} className="ai-response ai-response--error" role="alert">
                  <div className="ai-response-body">
                    <p className="ai-response-text ai-error-text">{msg.content}</p>
                    {msg.retryQuestion && onRetry && (
                      <div className="ai-msg-actions">
                        <button
                          type="button"
                          className="msg-retry-btn"
                          disabled={isLoading || !paper}
                          onClick={() => onRetry(msg.retryQuestion!)}
                        >
                          <RefreshIcon width={12} height={12} />
                          <span>Retry</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            }

            if (isCancelledChatMessage(msg)) {
              return (
                <div key={msg.id} className="ai-response ai-response--cancelled">
                  <div className="ai-response-body">
                    <p className="ai-cancelled-label">{msg.content || 'Stopped'}</p>
                    {msg.retryQuestion && onRetry && (
                      <div className="ai-msg-actions">
                        <button
                          type="button"
                          className="msg-retry-btn"
                          disabled={isLoading || !paper}
                          onClick={() => onRetry(msg.retryQuestion!)}
                        >
                          <RefreshIcon width={12} height={12} />
                          <span>Retry</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            }

            return (
              <div key={msg.id} className="ai-response">
                <PaperStackIcon className="ai-response-icon" width={16} height={16} />
                <div className="ai-response-body">
                  <MarkdownText content={msg.content} />
                  <div className="ai-msg-actions">
                    <button
                      type="button"
                      className="msg-copy-btn"
                      aria-label="Copy reply"
                      onClick={() => void handleCopyMessage(msg.id, msg.content)}
                    >
                      {copiedId === msg.id ? (
                        <>
                          <CheckIcon width={12} height={12} />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <CopyIcon width={12} height={12} />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                    {onSaveQa && paper && (
                      <button
                        type="button"
                        className={`msg-copy-btn ${savedMsgIds.has(msg.id) ? 'is-saved' : ''}`}
                        onClick={() => {
                          const msgIdx = messages.findIndex((m) => m.id === msg.id);
                          const prevUser = msgIdx > 0 ? messages.slice(0, msgIdx).reverse().find((m) => m.role === 'user') : undefined;
                          onSaveQa(prevUser?.content || 'Paper question', msg.content, msg.source ?? null);
                          setSavedMsgIds((prev) => new Set(prev).add(msg.id));
                        }}
                      >
                        {savedMsgIds.has(msg.id) ? 'Saved' : 'Save'}
                      </button>
                    )}
                    {onTrustFeedback && paper && (
                      <>
                        <button
                          type="button"
                          className={`trust-btn ${ratedMsgIds[msg.id] === 1 ? 'is-selected' : ''}`}
                          onClick={() => {
                            setRatedMsgIds((prev) => ({ ...prev, [msg.id]: 1 }));
                            setFlaggedMsgId(null);
                            onTrustFeedback(paper.id, 'chat', 1, 'Helpful', msg.content);
                          }}
                        >
                          Helpful
                        </button>
                        <button
                          type="button"
                          className={`trust-btn ${ratedMsgIds[msg.id] === -1 ? 'is-flagged' : ''}`}
                          onClick={() => setFlaggedMsgId((cur) => (cur === msg.id ? null : msg.id))}
                        >
                          Flag
                        </button>
                      </>
                    )}
                    {msg.source === 'flashcard_reuse' && (
                      <span className="msg-source-tag">Free · flashcard</span>
                    )}
                    {msg.source === 'qa_cache' && (
                      <span className="msg-source-tag">Free · cached</span>
                    )}
                    {msg.grounding?.status === 'caution' && msg.grounding.unverifiedNumbers.length > 0 && (
                      <span className="grounding-pill is-caution">
                        Check: {msg.grounding.unverifiedNumbers.join(', ')}
                      </span>
                    )}
                  </div>
                  {flaggedMsgId === msg.id && paper && onTrustFeedback && (
                    <div className="trust-reasons">
                      {(['Hallucinated', 'Missed detail', 'Too verbose'] as const).map((reason) => (
                        <button
                          key={reason}
                          type="button"
                          className="trust-reason-chip"
                          onClick={() => {
                            setRatedMsgIds((prev) => ({ ...prev, [msg.id]: -1 }));
                            setFlaggedMsgId(null);
                            onTrustFeedback(paper.id, 'chat', -1, reason, msg.content);
                            onAnnounce?.(`Flagged reply: ${reason}`);
                          }}
                        >
                          {reason}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {isLoading && (
          <div className="ai-response" aria-hidden="false">
            <PaperStackIcon className="ai-response-icon" width={16} height={16} />
            <p className="ai-response-text ai-thinking">Reading paper abstract…</p>
          </div>
        )}

        <div ref={threadEndRef} />
      </div>

      <div className="ai-footer">
        {messages.length > 0 && (
          <div className="prompt-chips" role="group" aria-label="Follow-up questions">
            {suggestedPrompts.map((prompt) => {
              const badge = getPromptBadge(prompt);
              return (
                <button
                  key={prompt}
                  type="button"
                  className="prompt-chip"
                  disabled={!paper || isLoading || Boolean(badge?.isBlocked)}
                  onClick={() => handlePromptClick(prompt)}
                >
                  <span>{prompt}</span>
                  {badge && (
                    <span
                      className={`chip-cost-badge ${badge.isFree ? 'is-free' : badge.isBlocked ? 'is-blocked' : ''}`}
                    >
                      {badge.label}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        <div className="ai-composer-stack">
          <form ref={formRef} className="ai-composer" onSubmit={handleSubmit}>
            <label htmlFor={inputId} className="visually-hidden">
              Ask a question about this paper
            </label>
            <textarea
              ref={(node) => {
                localTextareaRef.current = node;
                if (inputRef) inputRef.current = node;
              }}
              id={inputId}
              className="ai-textarea"
              rows={1}
              placeholder={
                isQuotaDepleted
                  ? `Daily AI limit reached (resets in ${resetsIn}).`
                  : 'Ask about methods, results, or limits…'
              }
              value={draft}
              disabled={!paper || isQuotaDepleted}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
            />

            {isLoading ? (
              <button
                type="button"
                className="send-btn is-stop"
                aria-label="Stop generating"
                title="Stop"
                onClick={onStop}
              >
                <StopIcon width={14} height={14} />
              </button>
            ) : (
              <button
                type="submit"
                className={`send-btn ${canSubmit ? 'is-ready' : ''}`}
                aria-label="Send question"
                disabled={!canSubmit}
              >
                <ArrowUpIcon width={16} height={16} />
              </button>
            )}
          </form>
          <span className="composer-hint">
            {hasRemoteBackend ? 'Grounded in abstract' : '0 tokens · Enter to send'}
          </span>
        </div>
      </div>
    </aside>
  );

  if (isMobile) {
    return (
      <div className="overlay-backdrop overlay-backdrop--sheet" role="presentation" onClick={onClose}>
        <div className="sheet-slot" onClick={(e) => e.stopPropagation()}>
          {panel}
        </div>
      </div>
    );
  }

  return panel;
}
