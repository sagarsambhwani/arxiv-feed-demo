interface LiveAnnouncerProps {
  message: string;
  announceId?: number;
}

export function LiveAnnouncer({ message, announceId }: LiveAnnouncerProps) {
  return (
    <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
      {message ? <span key={announceId ?? message}>{message}</span> : null}
    </div>
  );
}
