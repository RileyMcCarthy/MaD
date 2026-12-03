import { ReactNode, useEffect, useEffectEvent, useId, useRef } from 'react';

interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  width?: number;
}

/** What Tab stops on: a disabled control takes no focus, so it is left out. */
const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
  '[tabindex]:not([tabindex="-1"])';

/**
 * Controls that stay usable while a dialog is open: STOP. The stylesheet
 * stacks them above the dialog's backdrop, and Tab reaches them from the
 * dialog after its own controls.
 */
const ABOVE_DIALOGS = '[data-above-dialogs]';

/**
 * Lightweight modal dialog (no UI library) with focus management and a focus
 * trap. Tab cycles through the dialog's controls, then STOP.
 */
export default function Modal({ open, title, onClose, children, width = 760 }: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Screens hand over a new onClose on every render; reading it as an event
  // keeps the focus where the operator put it while the screen redraws.
  const close = useEffectEvent(onClose);

  useEffect(() => {
    if (!open) return undefined;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    // Move focus into the dialog so screen readers announce it: onto the
    // control marked data-autofocus (the safe choice of a dialog that asks
    // before something that cannot be undone), else the first.
    const dialog = dialogRef.current;
    const first =
      dialog?.querySelector<HTMLElement>('[data-autofocus]') ?? dialog?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? dialog)?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close();
        return;
      }
      if (e.key !== 'Tab' || !dialog) return;
      e.preventDefault();
      const cycle = [
        ...dialog.querySelectorAll<HTMLElement>(FOCUSABLE),
        ...document.querySelectorAll<HTMLElement>(ABOVE_DIALOGS),
      ].filter((el) => el.offsetParent !== null);
      if (cycle.length === 0) return;
      const at = cycle.indexOf(document.activeElement as HTMLElement);
      const step = e.shiftKey ? -1 : 1;
      const next = at < 0 ? (e.shiftKey ? cycle.length - 1 : 0) : (at + step + cycle.length) % cycle.length;
      cycle[next].focus();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      // Restore focus to the element that opened the dialog.
      previouslyFocused?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        className="modal"
        style={{ maxWidth: width }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id={titleId} style={{ margin: 0 }}>
            {title}
          </h2>
          <button onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}
