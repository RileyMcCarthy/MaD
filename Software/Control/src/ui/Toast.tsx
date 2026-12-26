import { useEffect } from 'react';
import { NotificationType } from '../domain/types';
import { useStore, type UiNotification } from '../store/useStore';

/** At most this many toasts show at once: the newest. */
const MAX_VISIBLE_TOASTS = 5;

/** How long a notification stays, from the moment it was raised. Errors and
 *  warnings linger longer so they stay readable. */
function toastLifetimeMs(type: NotificationType): number {
  return type === NotificationType.ERROR || type === NotificationType.WARN ? 8000 : 4000;
}

/**
 * A notification as a toast; clicking it, Enter or Space dismisses it.
 *
 * Its accessible name is fixed and the message is its description: clicks are
 * recorded for bug reports under a control's test id or aria label, and a
 * message can carry what the user typed (a test or profile name), so the
 * message must not be part of either.
 */
export default function Toast({ n, onDismiss }: { n: UiNotification; onDismiss: (id: number) => void }) {
  const messageId = `toast-message-${n.id}`;
  return (
    <div
      className={`toast ${n.Type}`}
      onClick={() => onDismiss(n.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onDismiss(n.id);
        }
      }}
      role="button"
      tabIndex={0}
      data-testid="toast-dismiss"
      aria-label="Dismiss notification"
      aria-describedby={messageId}
    >
      <span id={messageId}>{n.Message}</span>
    </div>
  );
}

/**
 * The notification stack. Each notification leaves at a fixed time after it
 * was raised, whether it is on screen or waiting behind the newest
 * {@link MAX_VISIBLE_TOASTS}: its deadline is fixed when it is raised, so a
 * toast arriving or leaving never extends another's.
 */
export function Toasts() {
  const notifications = useStore((s) => s.notifications);
  const dismiss = useStore((s) => s.dismissNotification);
  useEffect(() => {
    const now = Date.now();
    const timers = notifications.map((n) =>
      setTimeout(() => dismiss(n.id), Math.max(0, n.t + toastLifetimeMs(n.Type) - now)),
    );
    return () => timers.forEach(clearTimeout);
  }, [notifications, dismiss]);
  return (
    <div className="toasts">
      {notifications.slice(-MAX_VISIBLE_TOASTS).map((n) => (
        <Toast key={n.id} n={n} onDismiss={dismiss} />
      ))}
    </div>
  );
}
