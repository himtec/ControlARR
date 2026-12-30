import { useSyncExternalStore } from 'react';
import { CircleCheck, Info, OctagonX } from 'lucide-react';

type Kind = 'ok' | 'err' | 'info';
interface Toast {
  id: number;
  kind: Kind;
  text: string;
}

let toasts: Toast[] = [];
const listeners = new Set<() => void>();
let nextId = 1;

function push(kind: Kind, text: string) {
  const t = { id: nextId++, kind, text };
  toasts = [...toasts.slice(-2), t];
  listeners.forEach((l) => l());
  setTimeout(() => {
    toasts = toasts.filter((x) => x.id !== t.id);
    listeners.forEach((l) => l());
  }, kind === 'err' ? 6000 : 3000);
}

export const toast = {
  ok: (t: string) => push('ok', t),
  err: (t: string) => push('err', t),
  info: (t: string) => push('info', t),
};

const ICON = { ok: CircleCheck, err: OctagonX, info: Info };
const TONE = { ok: 'text-ok', err: 'text-err', info: 'text-info' };

export function Toaster() {
  const list = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => toasts,
  );
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(84px+env(safe-area-inset-bottom))] z-[70] flex flex-col items-center gap-2 px-4 lg:bottom-6">
      {list.map((t) => {
        const Icon = ICON[t.kind];
        return (
          <div
            key={t.id}
            role={t.kind === 'err' ? 'alert' : 'status'}
            className="animate-pop-in pointer-events-auto flex max-w-md items-start gap-2.5 rounded-2xl border border-line-strong bg-overlay px-4 py-3 text-sm shadow-[var(--shadow)]"
          >
            <Icon className={`mt-0.5 size-4 shrink-0 ${TONE[t.kind]}`} aria-hidden />
            <span className="leading-snug">{t.text}</span>
          </div>
        );
      })}
    </div>
  );
}
