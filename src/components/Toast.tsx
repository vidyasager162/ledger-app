import { useEffect } from 'react';
import { SHEET_OPENED } from './Sheet';

export interface ToastMsg {
  text: string;
  action?: { label: string; run: () => void | Promise<void> };
}

export function Toast({ msg, onDone }: { msg: ToastMsg; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, msg.action || msg.text.length > 50 ? 6000 : 3000);
    window.addEventListener(SHEET_OPENED, onDone);
    return () => {
      clearTimeout(t);
      window.removeEventListener(SHEET_OPENED, onDone);
    };
  }, [msg, onDone]);

  return (
    <div className="toast" role="status">
      <span>{msg.text}</span>
      {msg.action && (
        <button
          className="toast-action"
          onClick={async () => {
            await msg.action!.run();
            onDone();
          }}
        >
          {msg.action.label}
        </button>
      )}
    </div>
  );
}
