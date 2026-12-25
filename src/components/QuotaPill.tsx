import { useEffect, useId, useRef, useState } from 'react';
import type { QuotaSnapshot } from '../types/paper';

interface QuotaPillProps {
  quota: QuotaSnapshot;
  effectiveRemaining: number;
  isWarning: boolean;
  isDepleted: boolean;
  resetsIn: string;
  profileName: string;
}

export function QuotaPill({
  quota,
  effectiveRemaining,
  isWarning,
  isDepleted,
  resetsIn,
  profileName,
}: QuotaPillProps) {
  const [open, setOpen] = useState(false);
  const popoverId = useId();
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const userPct = Math.min(100, Math.round((quota.userUsed / Math.max(1, quota.userLimit)) * 100));
  const sharedPct = Math.min(
    100,
    Math.round((quota.sharedUsed / Math.max(1, quota.sharedLimit)) * 100),
  );
  const neuronsPct = Math.min(
    100,
    Math.round((quota.estNeuronsUsed / Math.max(1, quota.estNeuronsLimit)) * 100),
  );

  const toneClass = isDepleted ? 'is-depleted' : isWarning ? 'is-warning' : 'is-healthy';
  const label = isDepleted ? '0 left' : `${effectiveRemaining} left`;

  return (
    <div className="quota-wrap" ref={rootRef}>
      <button
        type="button"
        className={`quota-pill ${toneClass}`}
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label={`Daily AI requests remaining: ${label}. Click for details.`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="quota-dot" aria-hidden="true" />
        <span>{label}</span>
      </button>

      {open && (
        <div
          id={popoverId}
          className="quota-popover"
          role="region"
          aria-label="Daily AI quota details"
        >
          <div className="quota-popover-head">
            <strong>Daily AI credits</strong>
            <span className="quota-reset">Resets in {resetsIn}</span>
          </div>

          <div className="quota-meter">
            <div className="quota-meter-row">
              <span>{profileName}</span>
              <span>
                {quota.userUsed} / {quota.userLimit}
              </span>
            </div>
            <div className="quota-bar" aria-hidden="true">
              <div className={`quota-bar-fill ${toneClass}`} style={{ width: `${userPct}%` }} />
            </div>
          </div>

          <div className="quota-meter">
            <div className="quota-meter-row">
              <span>Shared pool</span>
              <span>
                {quota.sharedUsed} / {quota.sharedLimit}
              </span>
            </div>
            <div className="quota-bar" aria-hidden="true">
              <div className="quota-bar-fill" style={{ width: `${sharedPct}%` }} />
            </div>
          </div>

          <div className="quota-meter">
            <div className="quota-meter-row">
              <span>Est. Neurons</span>
              <span>
                ~{quota.estNeuronsUsed.toLocaleString()} / {quota.estNeuronsLimit.toLocaleString()}
              </span>
            </div>
            <div className="quota-bar" aria-hidden="true">
              <div className="quota-bar-fill" style={{ width: `${neuronsPct}%` }} />
            </div>
          </div>

          <div className="quota-footer-meta">
            <span>{quota.cacheHitsToday} free cache hits today</span>
            <span>Local estimates · resets 00:00 UTC</span>
          </div>
        </div>
      )}
    </div>
  );
}
