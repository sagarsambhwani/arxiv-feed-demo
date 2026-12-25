import { useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { hasRemoteBackend } from '../services/paperAssistant';
import type { UserPreferences, UserProfile } from '../types/paper';
import { CloseIcon } from './Icons';

const ALL_ARXIV_CATEGORIES = [
  'cs.AI',
  'cs.LG',
  'cs.CL',
  'cs.CV',
  'cs.RO',
  'math.ST',
  'q-bio.NC',
  'cs.HC',
  'cs.CY',
  'q-bio.QM',
  'stat.AP',
] as const;

interface PreferencesDialogProps {
  profile: UserProfile;
  availableCategories: string[];
  preferences: UserPreferences;
  isSaving: boolean;
  saveError?: string | null;
  restoreFocusRef?: RefObject<HTMLElement | null>;
  onSave: (prefs: UserPreferences) => void;
  onClose: () => void;
}

export function PreferencesDialog({
  profile,
  availableCategories,
  preferences,
  isSaving,
  saveError,
  restoreFocusRef,
  onSave,
  onClose,
}: PreferencesDialogProps) {
  const [selectedCats, setSelectedCats] = useState<Set<string>>(
    () => new Set(preferences.categories),
  );
  const [keywordInput, setKeywordInput] = useState(() => preferences.keywords.join(', '));
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useFocusTrap(true, dialogRef, onClose, { restoreFocusRef });

  const categories = Array.from(new Set([...ALL_ARXIV_CATEGORIES, ...availableCategories]));

  const toggleCategory = (cat: string) => {
    setSelectedCats((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const keywords = Array.from(
      new Set(
        keywordInput
          .split(',')
          .map((k) => k.trim())
          .filter((k) => k.length >= 2),
      ),
    ).slice(0, 48);

    onSave({
      categories: Array.from(selectedCats),
      keywords,
    });
  };

  return (
    <div className="overlay-backdrop overlay-backdrop--center" role="presentation" onClick={onClose}>
      <div
        ref={dialogRef}
        className="prefs-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="prefs-header">
          <div>
            <h2 id={titleId} className="prefs-title">
              Customize {profile.name}’s feed
            </h2>
            <p className="prefs-subtitle">
              {hasRemoteBackend
                ? 'Saved separately in D1 · 0 AI tokens used for ranking.'
                : 'Saved locally in your browser · 0 AI tokens used.'}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn icon-btn--subtle icon-btn--sm"
            aria-label="Close preferences"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <form className="prefs-form" onSubmit={handleSubmit}>
          {saveError && (
            <div className="prefs-error" role="alert">
              {saveError}
            </div>
          )}

          <fieldset className="prefs-fieldset">
            <legend className="prefs-legend">Boost categories</legend>
            <div className="category-chips">
              {categories.map((cat) => {
                const active = selectedCats.has(cat);
                return (
                  <button
                    key={cat}
                    type="button"
                    className={`category-chip ${active ? 'is-selected' : ''}`}
                    aria-pressed={active}
                    onClick={() => toggleCategory(cat)}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <label className="prefs-field">
            <span className="prefs-legend">Interest keywords (comma-separated)</span>
            <input
              type="text"
              className="prefs-input"
              placeholder="e.g. diffusion, agents, quantization, alignment"
              value={keywordInput}
              onChange={(e) => setKeywordInput(e.target.value)}
            />
            <span className="prefs-help">
              Matches boost titles (+15) and abstracts (+8) immediately.
            </span>
          </label>

          <div className="prefs-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setSelectedCats(new Set());
                setKeywordInput('');
              }}
            >
              Clear
            </button>
            <button type="submit" className="btn-primary" disabled={isSaving}>
              {isSaving ? 'Saving…' : 'Save & Re-rank'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
