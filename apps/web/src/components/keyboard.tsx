import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';

/** Desktop shortcuts: "/" focuses the page search, "g" then h/l/d/v/s jumps between sections. */
export function Keyboard() {
  const nav = useNavigate();
  const pendingG = useRef(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') {
        const input = document.querySelector<HTMLInputElement>('[data-search]');
        if (input) {
          e.preventDefault();
          input.focus();
        }
        return;
      }
      if (e.key === 'g') {
        pendingG.current = Date.now();
        return;
      }
      if (Date.now() - pendingG.current < 1000) {
        const to = { h: '/', l: '/library', d: '/downloads', v: '/vpn', s: '/settings', a: '/activity' }[e.key];
        if (to) nav(to);
        pendingG.current = 0;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nav]);
  return null;
}
