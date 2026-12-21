import { dismissToast, useToasts } from '../app/toast';

export function ToastHost() {
  const toasts = useToasts();
  return (
    <div className="toasts" aria-live="polite" aria-atomic="false">
      {toasts.map((t) => (
        <button key={t.id} type="button" className={`toast ${t.kind}`} onClick={() => dismissToast(t.id)}>
          <span>{t.message}</span>
        </button>
      ))}
    </div>
  );
}
