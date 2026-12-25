import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import type { Paper } from '../types/paper';
import { CloseIcon, SearchIcon, StarIcon } from './Icons';

interface FeedQueueProps {
  papers: Paper[];
  activePaperId: string | null;
  starredIds: Set<string>;
  skippedIds: Set<string>;
  restoreFocusRef?: RefObject<HTMLElement | null>;
  onSelectPaper: (paperId: string) => void;
  onClose: () => void;
}

export function FeedQueue({
  papers,
  activePaperId,
  starredIds,
  skippedIds,
  restoreFocusRef,
  onSelectPaper,
  onClose,
}: FeedQueueProps) {
  const [query, setQuery] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const titleId = useId();
  const listboxId = useId();

  useFocusTrap(true, dialogRef, onClose, {
    initialFocusRef: inputRef,
    restoreFocusRef,
  });

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return papers;
    return papers.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.authors.toLowerCase().includes(q) ||
        p.arxivId.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        (p.recommendationReason?.toLowerCase().includes(q) ?? false),
    );
  }, [papers, query]);

  const [highlightedIndex, setHighlightedIndex] = useState<number>(() => {
    if (!activePaperId) return 0;
    const idx = papers.findIndex((p) => p.id === activePaperId);
    return idx >= 0 ? idx : 0;
  });

  useEffect(() => {
    setHighlightedIndex((prev) => {
      if (filtered.length === 0) return -1;
      if (prev < 0) return 0;
      return Math.min(prev, filtered.length - 1);
    });
  }, [filtered.length]);

  useEffect(() => {
    const paper = highlightedIndex >= 0 ? filtered[highlightedIndex] : null;
    if (!paper) return;
    optionRefs.current.get(paper.id)?.scrollIntoView({ block: 'nearest' });
  }, [highlightedIndex, filtered]);

  const activeDescendantId =
    highlightedIndex >= 0 && filtered[highlightedIndex]
      ? `${listboxId}-opt-${filtered[highlightedIndex].id}`
      : undefined;

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (filtered.length === 0) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % filtered.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlightedIndex((prev) => (prev <= 0 ? filtered.length - 1 : prev - 1));
    } else if (event.key === 'Enter' && highlightedIndex >= 0 && filtered[highlightedIndex]) {
      event.preventDefault();
      onSelectPaper(filtered[highlightedIndex].id);
      onClose();
    }
  };

  return (
    <div className="overlay-backdrop overlay-backdrop--center" role="presentation" onClick={onClose}>
      <div
        ref={dialogRef}
        className="queue-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="visually-hidden">
          Search papers and feed queue
        </h2>

        <div className="queue-search-row">
          <SearchIcon className="queue-search-icon" />
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={activeDescendantId}
            aria-autocomplete="list"
            className="queue-search-input"
            placeholder="Search title, author, arXiv ID, or topic…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlightedIndex(0);
            }}
            onKeyDown={handleSearchKeyDown}
          />
          <button
            type="button"
            className="icon-btn icon-btn--subtle icon-btn--sm"
            aria-label="Close search"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="queue-meta">
          <span>
            {filtered.length} paper{filtered.length === 1 ? '' : 's'}
          </span>
          <span className="queue-hint">↑↓ to navigate · Enter to open · Esc to close</span>
        </div>

        <ul id={listboxId} className="queue-list" role="listbox" aria-label="Matching papers">
          {filtered.length === 0 ? (
            <li className="queue-empty" role="presentation">
              No matching papers in this view.
            </li>
          ) : (
            filtered.map((paper, idx) => {
              const isActive = paper.id === activePaperId;
              const isHighlighted = idx === highlightedIndex;
              const isStarred = starredIds.has(paper.id);
              const isSkipped = skippedIds.has(paper.id);
              const optionId = `${listboxId}-opt-${paper.id}`;
              return (
                <li key={paper.id} role="presentation">
                  <button
                    ref={(el) => {
                      if (el) optionRefs.current.set(paper.id, el);
                      else optionRefs.current.delete(paper.id);
                    }}
                    id={optionId}
                    type="button"
                    role="option"
                    aria-selected={isHighlighted}
                    className={`queue-item ${isActive ? 'is-active' : ''} ${isHighlighted ? 'is-highlighted' : ''} ${isSkipped ? 'is-skipped' : ''}`}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    onClick={() => {
                      onSelectPaper(paper.id);
                      onClose();
                    }}
                  >
                    <div className="queue-item-top">
                      <span className="queue-item-cat">{paper.category}</span>
                      <span className="queue-item-id">{paper.arxivId}</span>
                      {isStarred && <StarIcon filled className="queue-item-star" width={14} height={14} />}
                      {paper.recommendationReason && !isSkipped && (
                        <span className="queue-item-reason">{paper.recommendationReason}</span>
                      )}
                      {isSkipped && <span className="queue-item-reason">Skipped</span>}
                      <span className="queue-item-idx">#{idx + 1}</span>
                    </div>
                    <p className="queue-item-title">{paper.title}</p>
                    <p className="queue-item-authors">{paper.authors}</p>
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </div>
    </div>
  );
}
