import { useEffect } from 'react';

export interface ToastMsg {
  text: string;
  action?: { label: string; run: () => void | Promise<void> };
}

export function Toast({ msg, onDone }: { msg: ToastMsg; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, msg.action ? 6000 : 3000);
    return () => clearTimeout(t);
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
