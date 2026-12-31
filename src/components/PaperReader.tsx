import type { RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import type {
  ContentTab,
  FeedFilter,
  FeedbackOrInteractionAction,
  GroundingReport,
  Paper,
  PaperFlashcard,
  UserProfile,
} from '../types/paper';
import { hasRemoteBackend } from '../services/paperAssistant';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  CopyIcon,
  HeartIcon,
  PaperStackIcon,
  RefreshIcon,
  SearchIcon,
  SidebarIcon,
  SkipIcon,
  StarIcon,
  ZapIcon,
} from './Icons';
import { MathText } from './MathText';

interface PaperReaderProps {
  profile: UserProfile;
  paper: Paper | null;
  paperIndex: number;
  totalPapers: number;
  isLoadingPapers: boolean;
  isReranking?: boolean;
  isOfflineSample: boolean;
  isNetworkOffline?: boolean;
  filter: FeedFilter;
  favoritesCount: number;
  contentTab: ContentTab;
  flashcard: PaperFlashcard | null;
  flashcardGrounding?: GroundingReport | null;
  flashcardLoading: boolean;
  flashcardError: string | null;
  isStarred: boolean;
  isSkipped: boolean;
  canNavigate: boolean;
  pendingRerank: boolean;
  isMobile: boolean;
  inert?: boolean;
  sidebarCollapsed: boolean;
  assistantOpen: boolean;
  expandSidebarRef: RefObject<HTMLButtonElement | null>;
  openAssistantRef: RefObject<HTMLButtonElement | null>;
  openAssistantMobileRef: RefObject<HTMLButtonElement | null>;
  onSelectTab: (tab: ContentTab) => void;
  onRetryFlashcard: () => void;
  onRetryLoad?: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onToggleStar: () => void;
  onSkip: () => void;
  onRerank: () => void;
  onToggleFavoritesFilter: () => void;
  onResetFilter: () => void;
  onOpenSearch: () => void;
  onSwitchProfile: () => void;
  onOpenSidebar: () => void;
  onOpenAssistant: (source: 'desktop' | 'mobileTop' | 'mobileBottom') => void;
  onTrackSignal?: (paperId: string, action: FeedbackOrInteractionAction) => void;
  onTrustFeedback?: (
    paperId: string,
    targetType: 'flashcard' | 'chat',
    rating: 1 | -1,
    reason?: string,
    snippet?: string,
  ) => void;
  onAnnounce?: (message: string) => void;
}

function formatBreakdownTooltip(paper: Paper): string | undefined {
  const b = paper.scoreBreakdown;
  if (!b) return undefined;
  const sem = typeof b.semantic === 'number' ? ` · Sem +${b.semantic}` : '';
  const mom = typeof b.momentum === 'number' ? ` · Mom +${b.momentum}` : '';
  return `Score ${paper.recommendationScore ?? 0}/100 · Topic +${b.topic} · Sim +${b.similarity}${sem}${mom} · Author +${b.author} · Recency +${b.recency} · Neg ${b.negative}`;
}

interface RankBarRow {
  label: string;
  value: number;
  widthPct: number;
  isNegative?: boolean;
}

function getRankBarRows(paper: Paper): RankBarRow[] {
  const b = paper.scoreBreakdown;
  if (!b) return [];
  const raw: { label: string; value: number }[] = [
    { label: 'Topic', value: b.topic },
    { label: 'TF-IDF sim', value: b.similarity },
    ...(typeof b.semantic === 'number' && b.semantic !== 0 ? [{ label: 'Semantic', value: b.semantic }] : []),
    { label: 'Recency', value: b.recency },
    ...(typeof b.momentum === 'number' && b.momentum !== 0 ? [{ label: 'Momentum', value: b.momentum }] : []),
    { label: 'Author', value: b.author },
    ...(b.interaction !== 0 ? [{ label: 'Interaction', value: b.interaction }] : []),
    ...(b.negative !== 0 ? [{ label: 'Negative', value: b.negative }] : []),
  ];
  const maxAbs = Math.max(20, ...raw.map((r) => Math.abs(r.value)));
  return raw.map((r) => ({
    label: r.label,
    value: r.value,
    widthPct: Math.max(4, Math.min(100, Math.round((Math.abs(r.value) / maxAbs) * 100))),
    isNegative: r.value < 0,
  }));
}

interface EvidenceMatch {
  token: string;
  before: string;
  match: string;
  after: string;
}

function findNumericEvidence(flashcard: PaperFlashcard, abstract: string[]): EvidenceMatch[] {
  const fcText = [
    flashcard.tldr,
    flashcard.problem,
    flashcard.approach,
    flashcard.key_finding,
    flashcard.limitations,
  ]
    .filter(Boolean)
    .join(' ');
  const sentences = abstract
    .join(' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const numRe = /(?<![a-zA-Z0-9_])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(%?)/g;
  const seen = new Set<string>();
  const matches: EvidenceMatch[] = [];
  let m: RegExpExecArray | null;

  while ((m = numRe.exec(fcText)) !== null) {
    const rawNum = m[1];
    const pct = m[2];
    const val = Number.parseFloat(rawNum.replace(/,/g, ''));
    if (Number.isInteger(val) && val >= 0 && val <= 5 && !rawNum.includes('.') && !pct) continue;
    const token = `${rawNum}${pct}`;
    if (seen.has(token)) continue;
    seen.add(token);

    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const sentRe = new RegExp(`(?<!\\d)${escaped}(?!\\d)`);
    const sentence = sentences.find((s) => sentRe.test(s));
    if (!sentence) continue;
    const idx = sentence.search(sentRe);
    if (idx < 0) continue;

    const start = Math.max(0, idx - 34);
    const end = Math.min(sentence.length, idx + token.length + 42);
    matches.push({
      token,
      before: `${start > 0 ? '…' : ''}${sentence.slice(start, idx)}`,
      match: sentence.slice(idx, idx + token.length),
      after: `${sentence.slice(idx + token.length, end)}${end < sentence.length ? '…' : ''}`,
    });
  }

  return matches.slice(0, 6);
}

function buildBibtex(paper: Paper): string {
  const year = paper.publishedAt?.slice(0, 4) || paper.publishedDate.slice(-4) || '2026';
  const firstAuthor = paper.authors.split(',')[0]?.trim().split(/\s+/).pop() || 'author';
  const key = `${firstAuthor.toLowerCase().replace(/[^a-z0-9]/g, '')}${year}_${paper.id.replace(/[^a-z0-9]/gi, '')}`;
  return [
    `@article{${key},`,
    `  title={${paper.title}},`,
    `  author={${paper.authors}},`,
    `  journal={arXiv preprint arXiv:${paper.id}},`,
    `  year={${year}},`,
    `  url={https://arxiv.org/abs/${paper.id}}`,
    `}`,
  ].join('\n');
}

export function PaperReader({
  profile,
  paper,
  paperIndex,
  totalPapers,
  isLoadingPapers,
  isReranking = false,
  isOfflineSample,
  isNetworkOffline = false,
  filter,
  favoritesCount,
  contentTab,
  flashcard,
  flashcardGrounding,
  flashcardLoading,
  flashcardError,
  isStarred,
  isSkipped,
  canNavigate,
  pendingRerank,
  isMobile,
  inert = false,
  sidebarCollapsed,
  assistantOpen,
  expandSidebarRef,
  openAssistantRef,
  openAssistantMobileRef,
  onSelectTab,
  onRetryFlashcard,
  onRetryLoad,
  onPrevious,
  onNext,
  onToggleStar,
  onSkip,
  onRerank,
  onToggleFavoritesFilter,
  onResetFilter,
  onOpenSearch,
  onSwitchProfile: _onSwitchProfile,
  onOpenSidebar,
  onOpenAssistant,
  onTrackSignal,
  onTrustFeedback,
  onAnnounce,
}: PaperReaderProps) {
  const mainRef = useRef<HTMLElement>(null);
  const abstractTabRef = useRef<HTMLButtonElement>(null);
  const flashcardTabRef = useRef<HTMLButtonElement>(null);
  const bibtexTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copiedBibtex, setCopiedBibtex] = useState(false);
  const [fcRating, setFcRating] = useState<1 | -1 | null>(null);
  const [fcFlagOpen, setFcFlagOpen] = useState(false);
  const [showRankBreakdown, setShowRankBreakdown] = useState(false);
  const [showGroundingEvidence, setShowGroundingEvidence] = useState(false);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setFcRating(null);
    setFcFlagOpen(false);
    setShowRankBreakdown(false);
    setShowGroundingEvidence(false);
    mainRef.current?.scrollTo({ top: 0 });
  }, [paper?.id]);

  useEffect(() => {
    return () => {
      if (bibtexTimerRef.current) clearTimeout(bibtexTimerRef.current);
    };
  }, []);

  const handleCopyBibtex = async () => {
    if (!paper) return;
    try {
      await navigator.clipboard.writeText(buildBibtex(paper));
      setCopiedBibtex(true);
      onTrackSignal?.(paper.id, 'bibtex_copy');
      onAnnounce?.('Copied BibTeX citation');
      if (bibtexTimerRef.current) clearTimeout(bibtexTimerRef.current);
      bibtexTimerRef.current = setTimeout(() => {
        bibtexTimerRef.current = null;
        setCopiedBibtex(false);
      }, 1800);
    } catch {
      onAnnounce?.('Unable to copy BibTeX citation');
    }
  };

  // Light horizontal swipe on phone to move between papers without hijacking vertical scroll
  const handleTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (!isMobile || event.touches.length !== 1) return;
    touchStartRef.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
  };

  const handleTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    if (!isMobile || !touchStartRef.current || !canNavigate || event.changedTouches.length !== 1) {
      return;
    }
    const dx = event.changedTouches[0].clientX - touchStartRef.current.x;
    const dy = event.changedTouches[0].clientY - touchStartRef.current.y;
    touchStartRef.current = null;
    if (Math.abs(dx) > 68 && Math.abs(dx) > Math.abs(dy) * 1.8) {
      if (dx < 0) onNext();
      else onPrevious();
    }
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      event.stopPropagation();
      const next: ContentTab = contentTab === 'abstract' ? 'flashcard' : 'abstract';
      onSelectTab(next);
      (next === 'abstract' ? abstractTabRef : flashcardTabRef).current?.focus();
    }
  };

  const renderFlashcardBody = () => {
    if (flashcardLoading) {
      return (
        <p className="flashcard-status" role="status" aria-live="polite">
          Generating concise flashcard from abstract…
        </p>
      );
    }

    if (flashcardError) {
      return (
        <div className="flashcard-error" role="alert">
          <p>{flashcardError}</p>
          <button type="button" className="retry-btn" onClick={onRetryFlashcard}>
            Retry
          </button>
        </div>
      );
    }

    if (!flashcard) {
      if (!hasRemoteBackend) {
        return (
          <p className="flashcard-status">
            Static demo snapshot — pre-cached flashcards are included for featured papers. Switch
            to the Abstract tab to read this paper&rsquo;s full abstract.
          </p>
        );
      }
      return (
        <p className="flashcard-status">
          Click Retry to generate a flashcard from this paper’s abstract.
        </p>
      );
    }

    const optionalRows = [
      { label: 'Problem', value: flashcard.problem },
      { label: 'Approach', value: flashcard.approach },
      { label: 'Key Finding', value: flashcard.key_finding },
      { label: 'Limitations', value: flashcard.limitations },
    ];
    const visibleRows = optionalRows.filter((row): row is { label: string; value: string } =>
      Boolean(row.value),
    );
    const omittedCount = optionalRows.length - visibleRows.length;

    return (
      <div className="flashcard-body">
        <div className="flashcard-tldr">{flashcard.tldr}</div>

        {visibleRows.map((row) => (
          <div key={row.label} className="flashcard-row">
            <h3 className="flashcard-label">{row.label}</h3>
            <p className="flashcard-value">{row.value}</p>
          </div>
        ))}

        {omittedCount > 0 && (
          <p className="flashcard-note">
            {omittedCount} optional field{omittedCount > 1 ? 's' : ''} omitted (not stated in
            abstract).
          </p>
        )}

        {paper && (() => {
          const evidence =
            flashcardGrounding && flashcardGrounding.checkedNumbers > 0
              ? findNumericEvidence(flashcard, paper.abstract)
              : [];
          return (
            <div className="trust-bar" role="group" aria-label="Flashcard accuracy check and feedback">
              {flashcardGrounding && (
                evidence.length > 0 ? (
                  <button
                    type="button"
                    className={`grounding-pill grounding-pill--btn ${flashcardGrounding.status === 'caution' ? 'is-caution' : 'is-verified'}`}
                    aria-expanded={showGroundingEvidence}
                    title={`Lexical overlap: ${Math.round(flashcardGrounding.lexicalOverlap * 100)}% · Click to inspect matched numbers`}
                    onClick={() => setShowGroundingEvidence((prev) => !prev)}
                  >
                    {flashcardGrounding.status === 'caution' && flashcardGrounding.unverifiedNumbers.length > 0
                      ? `Check numbers: ${flashcardGrounding.unverifiedNumbers.join(', ')}`
                      : `Numbers verified (${flashcardGrounding.checkedNumbers})`}
                    <span aria-hidden="true"> {showGroundingEvidence ? '▴' : '▾'}</span>
                  </button>
                ) : (
                  <span
                    className={`grounding-pill ${flashcardGrounding.status === 'caution' ? 'is-caution' : 'is-verified'}`}
                    title={`Lexical overlap: ${Math.round(flashcardGrounding.lexicalOverlap * 100)}% · Checked ${flashcardGrounding.checkedNumbers} number(s)`}
                  >
                    {flashcardGrounding.status === 'caution' && flashcardGrounding.unverifiedNumbers.length > 0
                      ? `Check numbers: ${flashcardGrounding.unverifiedNumbers.join(', ')}`
                      : flashcardGrounding.checkedNumbers > 0
                        ? `Numbers verified (${flashcardGrounding.checkedNumbers})`
                        : `${Math.round(flashcardGrounding.lexicalOverlap * 100)}% abstract match`}
                  </span>
                )
              )}
              <div className="trust-actions">
                <button
                  type="button"
                  className={`trust-btn ${fcRating === 1 ? 'is-selected' : ''}`}
                  aria-pressed={fcRating === 1}
                  onClick={() => {
                    setFcRating(1);
                    setFcFlagOpen(false);
                    onTrustFeedback?.(paper.id, 'flashcard', 1, 'Helpful', flashcard.tldr);
                    onAnnounce?.('Marked flashcard as helpful');
                  }}
                >
                  Helpful
                </button>
                <button
                  type="button"
                  className={`trust-btn ${fcRating === -1 ? 'is-flagged' : ''}`}
                  aria-pressed={fcRating === -1}
                  onClick={() => setFcFlagOpen((prev) => !prev)}
                >
                  Flag
                </button>
              </div>
              {showGroundingEvidence && evidence.length > 0 && flashcardGrounding && (
                <div className="grounding-evidence-panel">
                  <div className="grounding-evidence-head">
                    <span>Deterministic Match Against Verbatim Abstract</span>
                    <span>{Math.round(flashcardGrounding.lexicalOverlap * 100)}% overlap</span>
                  </div>
                  {evidence.map((ev) => (
                    <div key={ev.token} className="grounding-evidence-item">
                      <span className="grounding-evidence-tok">{ev.token}</span>
                      <span className="grounding-evidence-quote">
                        {ev.before}
                        <mark className="verified-mark">{ev.match}</mark>
                        {ev.after}
                      </span>
                    </div>
                  ))}
                  <p className="grounding-evidence-note">
                    Matched locally in your browser against the real abstract — zero API calls.
                  </p>
                </div>
              )}
              {fcFlagOpen && (
                <div className="trust-reasons">
                  {(['Hallucinated', 'Missed detail', 'Too verbose'] as const).map((reason) => (
                    <button
                      key={reason}
                      type="button"
                      className="trust-reason-chip"
                      onClick={() => {
                        setFcRating(-1);
                        setFcFlagOpen(false);
                        onTrustFeedback?.(paper.id, 'flashcard', -1, reason, flashcard.tldr);
                        onAnnounce?.(`Flagged flashcard: ${reason}`);
                      }}
                    >
                      {reason}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })()}
      </div>
    );
  };

  const badgeText =
    contentTab === 'abstract'
      ? 'Verbatim · 0 AI tokens'
      : flashcardLoading
        ? 'Generating…'
        : flashcard
          ? 'Cached flashcard'
          : hasRemoteBackend
            ? 'On-demand AI'
            : 'Abstract only';

  return (
    <main ref={mainRef} className="main-content" inert={inert ? true : undefined}>
      {/* Mobile Header Bar */}
      {isMobile && (
        <div className="mobile-top-bar">
          <div className="mobile-top-left">
            <button
              ref={expandSidebarRef}
              type="button"
              className="icon-btn icon-btn--subtle icon-btn--sm"
              aria-label="Open menu"
              aria-controls="sidebar-panel"
              aria-expanded={!sidebarCollapsed}
              onClick={onOpenSidebar}
            >
              <SidebarIcon />
            </button>
            <div
              className="mobile-profile-chip"
              aria-label={`Active profile: ${profile.name}`}
            >
              <span className="profile-avatar" aria-hidden="true">
                {profile.initial}
              </span>
              <span>{profile.name}</span>
            </div>
          </div>

          <div className="mobile-top-right">
            <button
              type="button"
              className="icon-btn icon-btn--subtle icon-btn--sm"
              aria-label="Search papers"
              onClick={onOpenSearch}
            >
              <SearchIcon width={18} height={18} />
            </button>
            <button
              type="button"
              className={`icon-btn icon-btn--subtle icon-btn--sm favorites-btn ${filter === 'favorites' ? 'is-active' : ''}`}
              aria-label={`Favorites (${favoritesCount})`}
              aria-pressed={filter === 'favorites'}
              onClick={onToggleFavoritesFilter}
            >
              <HeartIcon filled={filter === 'favorites'} width={18} height={18} />
              {favoritesCount > 0 && (
                <span className="favorites-badge" aria-hidden="true">
                  {favoritesCount}
                </span>
              )}
            </button>
            <button
              ref={openAssistantRef}
              type="button"
              className="mobile-ask-chip"
              aria-label="Open Paper Assistant"
              aria-controls="assistant-panel"
              aria-expanded={assistantOpen}
              onClick={() => onOpenAssistant('mobileTop')}
            >
              <ZapIcon width={16} height={16} />
              <span>Ask</span>
            </button>
          </div>
        </div>
      )}

      <div
        className="paper-column"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        {((!isMobile && (sidebarCollapsed || !assistantOpen)) ||
          isOfflineSample ||
          isNetworkOffline ||
          pendingRerank ||
          isReranking ||
          (!isLoadingPapers && totalPapers > 0)) && (
          <div className="feed-status-strip">
            <div className="feed-status-left">
              {!isMobile && sidebarCollapsed && (
                <button
                  ref={expandSidebarRef}
                  type="button"
                  className="icon-btn icon-btn--subtle icon-btn--sm"
                  aria-label="Expand sidebar"
                  aria-controls="sidebar-panel"
                  aria-expanded="false"
                  onClick={onOpenSidebar}
                >
                  <SidebarIcon width={18} height={18} />
                </button>
              )}
              {(isLoadingPapers || totalPapers > 0) && (
                <span className="feed-position">
                  {isLoadingPapers
                    ? 'Loading live papers…'
                    : `${filter === 'favorites' ? 'Favorites' : `${profile.name}’s feed`} · ${paperIndex + 1} / ${totalPapers}`}
                </span>
              )}
            </div>

            <div className="feed-status-actions">
              {(isOfflineSample || isNetworkOffline) && (
                <span className="offline-pill" role="status">
                  <span>{isNetworkOffline ? 'You’re offline' : 'Offline sample'}</span>
                  {onRetryLoad && (
                    <button
                      type="button"
                      className="offline-retry-btn"
                      disabled={isLoadingPapers || isReranking}
                      onClick={onRetryLoad}
                    >
                      Retry
                    </button>
                  )}
                </span>
              )}
              {(pendingRerank || isReranking) && (
                <button
                  type="button"
                  className="rerank-chip"
                  disabled={isReranking}
                  onClick={onRerank}
                >
                  <RefreshIcon width={13} height={13} />
                  <span>{isReranking ? 'Re-ranking…' : 'Re-rank feed'}</span>
                </button>
              )}
              {!isMobile && !assistantOpen && (
                <button
                  ref={openAssistantRef}
                  type="button"
                  className="reopen-assistant-btn reopen-assistant-btn--compact"
                  aria-label="Open Paper Assistant"
                  aria-controls="assistant-panel"
                  aria-expanded="false"
                  onClick={() => onOpenAssistant('desktop')}
                >
                  <PaperStackIcon width={16} height={16} />
                  <span>Paper Assistant</span>
                </button>
              )}
            </div>
          </div>
        )}

        {isLoadingPapers ? (
          <>
            <div className="paper-card skeleton-card" aria-busy="true" aria-label="Loading paper">
              <div className="skeleton-line skeleton-line--sm skeleton-center" />
              <div className="skeleton-line skeleton-line--lg skeleton-center" />
              <div className="skeleton-line skeleton-line--md skeleton-center" />
            </div>
            <div className="paper-card paper-description-card skeleton-card" aria-hidden="true">
              <div className="skeleton-line skeleton-line--sm" />
              <div className="skeleton-line" />
              <div className="skeleton-line" />
              <div className="skeleton-line skeleton-line--md" />
              <div className="skeleton-line" />
              <div className="skeleton-line skeleton-line--sm" />
            </div>
          </>
        ) : paper ? (
          <>
            {/* Deterministic Standard ArXiv Header Card */}
            <header className="paper-card paper-title-card">
              <div className="paper-meta-row">
                <span className="paper-category-pill">{paper.category}</span>
                <span className="paper-meta">{paper.publishedDate}</span>
                <span className="paper-meta-group">
                  <span className="paper-meta" aria-hidden="true">
                    ·
                  </span>
                  <a
                    className="paper-link"
                    href={`https://arxiv.org/abs/${paper.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Open ${paper.arxivId} on arXiv (opens in a new tab)`}
                  >
                    {paper.arxivId}
                  </a>
                </span>
                <span className="paper-meta-group">
                  <span className="paper-meta" aria-hidden="true">
                    ·
                  </span>
                  <a
                    className="paper-link"
                    href={`https://arxiv.org/pdf/${paper.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Open PDF for ${paper.title} (opens in a new tab)`}
                    onClick={() => onTrackSignal?.(paper.id, 'pdf_open')}
                  >
                    PDF
                  </a>
                </span>
                <span className="paper-meta-group">
                  <span className="paper-meta" aria-hidden="true">
                    ·
                  </span>
                  <a
                    className="paper-link"
                    href={
                      paper.hasHtml === false
                        ? `https://ar5iv.labs.arxiv.org/html/${paper.id}`
                        : `https://arxiv.org/html/${paper.id}`
                    }
                    target="_blank"
                    rel="noopener noreferrer"
                    title={
                      paper.hasHtml === false
                        ? 'arXiv native HTML unavailable — open ar5iv fallback'
                        : 'Open HTML version (if available on arXiv)'
                    }
                    aria-label={
                      paper.hasHtml === false
                        ? `Open ar5iv HTML fallback for ${paper.title} (opens in a new tab)`
                        : `Open HTML version for ${paper.title} (opens in a new tab)`
                    }
                    onClick={() => onTrackSignal?.(paper.id, 'html_open')}
                  >
                    {paper.hasHtml === false ? 'ar5iv' : 'HTML'}
                  </a>
                </span>
                <span className="paper-meta-group">
                  <span className="paper-meta" aria-hidden="true">
                    ·
                  </span>
                  <button
                    type="button"
                    className="paper-link-btn"
                    aria-label="Copy BibTeX citation"
                    onClick={() => void handleCopyBibtex()}
                  >
                    {copiedBibtex ? (
                      <>
                        <CheckIcon width={13} height={13} />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <CopyIcon width={13} height={13} />
                        <span>BibTeX</span>
                      </>
                    )}
                  </button>
                </span>
              </div>

              <h1 className="paper-title">{paper.title}</h1>
              <p className="paper-meta">{paper.authors}</p>
              {paper.recommendationReason && (
                paper.scoreBreakdown ? (
                  <>
                    <button
                      type="button"
                      className={`recommendation-pill recommendation-pill--btn ${paper.isExplore ? 'is-explore' : ''}`}
                      aria-expanded={showRankBreakdown}
                      title={formatBreakdownTooltip(paper)}
                      onClick={() => setShowRankBreakdown((prev) => !prev)}
                    >
                      <span>{paper.recommendationReason}</span>
                      {typeof paper.hfUpvotes === 'number' && paper.hfUpvotes >= 5 && (
                        <span className="momentum-tag"> · ▲ {paper.hfUpvotes}</span>
                      )}
                      {typeof paper.recommendationScore === 'number' && (
                        <span className="rank-score-chip">
                          {Math.round(paper.recommendationScore)}/100 {showRankBreakdown ? '▴' : '▾'}
                        </span>
                      )}
                    </button>
                    {showRankBreakdown && (
                      <div className="rank-breakdown-panel" role="region" aria-label="Recommendation score breakdown">
                        <div className="rank-breakdown-head">
                          <span>Ranker Breakdown (saved at snapshot)</span>
                          <span className="rank-breakdown-meta">MMR λ=0.72 · Explore 1-in-5</span>
                        </div>
                        <div className="rank-breakdown-rows">
                          {getRankBarRows(paper).map((row) => (
                            <div key={row.label} className="rank-row">
                              <span className="rank-row-label">{row.label}</span>
                              <div className="rank-bar-track" aria-hidden="true">
                                <div
                                  className={`rank-bar-fill ${row.isNegative ? 'is-negative' : ''}`}
                                  style={{ width: `${row.widthPct}%` }}
                                />
                              </div>
                              <span className={`rank-row-val ${row.isNegative ? 'is-negative' : ''}`}>
                                {row.value > 0 ? `+${row.value.toFixed(1)}` : row.value.toFixed(1)}
                              </span>
                            </div>
                          ))}
                        </div>
                        <p className="rank-breakdown-note">
                          Exported from <code>worker/src/recommender.ts</code> — zero client-side faking.
                        </p>
                      </div>
                    )}
                  </>
                ) : (
                  <p
                    className={`recommendation-pill ${paper.isExplore ? 'is-explore' : ''}`}
                    title={formatBreakdownTooltip(paper)}
                    aria-label={`Recommended because: ${paper.recommendationReason}`}
                  >
                    {paper.recommendationReason}
                    {typeof paper.hfUpvotes === 'number' && paper.hfUpvotes >= 5 && (
                      <span className="momentum-tag"> · ▲ {paper.hfUpvotes}</span>
                    )}
                  </p>
                )
              )}
            </header>

            {/* Main Card: Instant Abstract | Lazy Cached Flashcard */}
            <article className="paper-card paper-description-card">
              <div className="content-card-header">
                <div className="segmented-tabs" role="tablist" aria-label="Paper content view">
                  <button
                    ref={abstractTabRef}
                    id="tab-abstract"
                    type="button"
                    role="tab"
                    aria-selected={contentTab === 'abstract'}
                    aria-controls="panel-abstract"
                    tabIndex={contentTab === 'abstract' ? 0 : -1}
                    className={`seg-tab ${contentTab === 'abstract' ? 'is-active' : ''}`}
                    onClick={() => onSelectTab('abstract')}
                    onKeyDown={handleTabKeyDown}
                  >
                    Abstract
                  </button>
                  <button
                    ref={flashcardTabRef}
                    id="tab-flashcard"
                    type="button"
                    role="tab"
                    aria-selected={contentTab === 'flashcard'}
                    aria-controls="panel-flashcard"
                    tabIndex={contentTab === 'flashcard' ? 0 : -1}
                    className={`seg-tab ${contentTab === 'flashcard' ? 'is-active' : ''}`}
                    onClick={() => onSelectTab('flashcard')}
                    onKeyDown={handleTabKeyDown}
                  >
                    Flashcard
                  </button>
                </div>

                <span className="cache-badge">{badgeText}</span>
              </div>

              <div
                id="panel-abstract"
                role="tabpanel"
                aria-labelledby="tab-abstract"
                hidden={contentTab !== 'abstract'}
                className="paper-abstract"
              >
                <h2 className="visually-hidden">Abstract</h2>
                {paper.abstract.map((paragraph, idx) => (
                  <p key={idx}>
                    <MathText text={paragraph} />
                  </p>
                ))}
              </div>

              <div
                id="panel-flashcard"
                role="tabpanel"
                aria-labelledby="tab-flashcard"
                hidden={contentTab !== 'flashcard'}
              >
                <h2 className="visually-hidden">Flashcard</h2>
                {renderFlashcardBody()}
              </div>
            </article>

            {/* Desktop Action Controls */}
            {!isMobile && (
              <div className="action-controls" role="group" aria-label="Paper actions">
                <button
                  type="button"
                  className="icon-btn icon-btn--neutral"
                  aria-label="Previous paper (ArrowLeft)"
                  title="Previous (←)"
                  disabled={!canNavigate}
                  onClick={onPrevious}
                >
                  <ArrowLeftIcon />
                </button>

                <button
                  type="button"
                  className={`icon-btn icon-btn--neutral ${isSkipped ? 'is-skipped' : ''}`}
                  aria-label={isSkipped ? 'Paper marked as not interested' : 'Not interested / skip paper (x)'}
                  title="Skip (x)"
                  onClick={onSkip}
                >
                  <SkipIcon />
                </button>

                <button
                  type="button"
                  className={`icon-btn icon-btn--neutral ${isStarred ? 'is-starred' : ''}`}
                  aria-label={isStarred ? 'Remove paper from favorites (s)' : 'Save paper to favorites (s)'}
                  aria-pressed={isStarred}
                  title="Star (s)"
                  onClick={onToggleStar}
                >
                  <StarIcon filled={isStarred} />
                </button>

                <button
                  type="button"
                  className="icon-btn icon-btn--neutral"
                  aria-label="Next paper (ArrowRight)"
                  title="Next (→)"
                  disabled={!canNavigate}
                  onClick={onNext}
                >
                  <ArrowRightIcon />
                </button>
              </div>
            )}
          </>
        ) : (
          <section className="paper-card paper-empty-card">
            <h1 className="paper-title">
              {filter === 'favorites'
                ? `No Favorites for ${profile.name} Yet`
                : 'No Papers Match This Filter'}
            </h1>
            <p className="paper-meta">
              {filter === 'favorites'
                ? `Star papers in ${profile.name}’s feed to keep them here permanently and sharpen recommendations.`
                : 'Switch back to All categories or Feed to browse available papers.'}
            </p>
            <button type="button" className="nav-pill is-active empty-cta" onClick={onResetFilter}>
              Back to Feed
            </button>
          </section>
        )}
      </div>

      {/* Mobile Sticky Bottom Thumb Bar */}
      {isMobile && paper && !isLoadingPapers && (
        <div className="mobile-bottom-bar" role="group" aria-label="Paper actions">
          <button
            type="button"
            className="icon-btn icon-btn--neutral"
            aria-label="Previous paper"
            disabled={!canNavigate}
            onClick={onPrevious}
          >
            <ArrowLeftIcon />
          </button>

          <button
            type="button"
            className={`icon-btn icon-btn--neutral ${isSkipped ? 'is-skipped' : ''}`}
            aria-label="Not interested / skip paper"
            onClick={onSkip}
          >
            <SkipIcon />
          </button>

          <button
            type="button"
            className={`icon-btn icon-btn--neutral ${isStarred ? 'is-starred' : ''}`}
            aria-label={isStarred ? 'Remove paper from favorites' : 'Save paper to favorites'}
            aria-pressed={isStarred}
            onClick={onToggleStar}
          >
            <StarIcon filled={isStarred} />
          </button>

          <button
            ref={openAssistantMobileRef}
            type="button"
            className="mobile-ask-primary"
            aria-label="Open Paper Assistant"
            aria-controls="assistant-panel"
            aria-expanded={assistantOpen}
            onClick={() => onOpenAssistant('mobileBottom')}
          >
            <ZapIcon width={17} height={17} />
            <span>Ask AI</span>
          </button>

          <button
            type="button"
            className="icon-btn icon-btn--neutral"
            aria-label="Next paper"
            disabled={!canNavigate}
            onClick={onNext}
          >
            <ArrowRightIcon />
          </button>
        </div>
      )}
    </main>
  );
}
