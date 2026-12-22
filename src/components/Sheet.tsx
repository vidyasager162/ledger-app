import { useEffect, useRef, type ReactNode } from 'react';

/** Sent when a sheet opens, so a leftover message doesn't sit on top of its fields. */
export const SHEET_OPENED = 'ledger:sheet-opened';

interface Props {
  title: string;
  onClose: () => void;
  onSubmit: () => void;
  actions: ReactNode;
  children: ReactNode;
}

/** The app's pop-up form: a bottom sheet on phones, a dialog on wider screens. Esc closes, Ctrl+Enter saves. */
export function Sheet({ title, onClose, onSubmit, actions, children }: Props) {
  const latest = useRef({ onClose, onSubmit });
  latest.current = { onClose, onSubmit };

  useEffect(() => {
    window.dispatchEvent(new Event(SHEET_OPENED));
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') latest.current.onClose();
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        latest.current.onSubmit();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <div className="sheet-handle" aria-hidden />
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {children}
        <div className="modal-actions">{actions}</div>
      </form>
    </div>
  );
}
