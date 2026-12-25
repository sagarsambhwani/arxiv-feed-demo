import { useCallback, useEffect, useState } from 'react';
import type { QuotaSnapshot } from '../types/paper';

function formatCountdown(resetsAtUtc: string, nowMs: number): string {
  const targetMs = Date.parse(resetsAtUtc);
  if (Number.isNaN(targetMs)) return '00:00 UTC';
  const diffMin = Math.max(0, Math.ceil((targetMs - nowMs) / 60_000));
  const hours = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function useQuota() {
  const [quota, setQuota] = useState<QuotaSnapshot | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Local 1-minute tick solely for the UTC reset countdown (zero network polling)
  useEffect(() => {
    if (!quota) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [quota]);

  const updateQuota = useCallback((next: QuotaSnapshot | null | undefined) => {
    if (next) {
      setQuota(next);
      setNowMs(Date.now());
    }
  }, []);

  const resetQuota = useCallback(() => {
    setQuota(null);
  }, []);

  const effectiveRemaining = quota
    ? Math.min(quota.userRemaining, quota.sharedRemaining)
    : null;
  const isDepleted = Boolean(quota && (quota.degradedReason || effectiveRemaining === 0));
  const isWarning = Boolean(
    quota && !isDepleted && ((effectiveRemaining !== null && effectiveRemaining <= 7) || quota.sharedUsed >= 70),
  );
  const resetsIn = quota ? formatCountdown(quota.resetsAtUtc, nowMs) : '';

  return {
    quota,
    effectiveRemaining,
    isDepleted,
    isWarning,
    resetsIn,
    updateQuota,
    resetQuota,
  };
}
