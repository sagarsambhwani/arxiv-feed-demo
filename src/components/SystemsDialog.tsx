import { useId, useRef } from 'react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { CloseIcon } from './Icons';

interface SystemsDialogProps {
  onClose: () => void;
}

const METRICS = [
  { label: 'Grounding Eval', value: '15 / 15', sub: '21/21 nums', tone: 'is-good' },
  { label: 'D1 Storage', value: '780 KB', sub: '0.015% of 5 GB', tone: '' },
  { label: 'Int8 Vectors', value: '384 B', sub: 'per paper', tone: '' },
  { label: '7d Errors', value: '0 / 385', sub: 'invocations', tone: 'is-good' },
] as const;

const CACHE_TIERS = [
  { name: '0 · Verbatim abstract + ranking', cost: '0 tokens · instant' },
  { name: '1 · D1 flashcard & qa_cache', cost: '0 tokens · cached' },
  { name: '2 · Workers AI (gemma-4-26b)', cost: 'soft-capped 8k/day' },
] as const;

export function SystemsDialog({ onClose }: SystemsDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useFocusTrap(true, dialogRef, onClose);

  return (
    <div className="overlay-backdrop overlay-backdrop--center" role="presentation" onClick={onClose}>
      <div
        ref={dialogRef}
        className="prefs-dialog systems-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="prefs-header">
          <div>
            <h2 id={titleId} className="prefs-title">
              How ArXiv Feed Runs
            </h2>
            <p className="prefs-subtitle">
              Snapshot from production backend (frozen here to protect Free Tier quotas).
            </p>
          </div>
          <button
            type="button"
            className="icon-btn icon-btn--subtle icon-btn--sm"
            aria-label="Close system notes"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="systems-body">
          <div className="systems-metrics-grid">
            {METRICS.map((m) => (
              <div key={m.label} className="systems-metric-card">
                <span className="systems-metric-label">{m.label}</span>
                <span className={`systems-metric-value ${m.tone}`}>{m.value}</span>
                <span className="systems-metric-sub">{m.sub}</span>
              </div>
            ))}
          </div>

          <div className="systems-tiers">
            <h3 className="systems-tiers-title">3-Tier Cost Control (Production Reference)</h3>
            {CACHE_TIERS.map((tier) => (
              <div key={tier.name} className="systems-tier-row">
                <span className="systems-tier-name">{tier.name}</span>
                <span className="systems-tier-cost">{tier.cost}</span>
              </div>
            ))}
          </div>

          <div className="systems-footer">
            <span className="systems-footer-note">
              Full Cloudflare Worker + D1 migrations live in <code>worker/src/</code>.
            </span>
            <button type="button" className="btn-primary" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
