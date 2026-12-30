import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { QueryClient } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister';
import './styles.css';
import { router } from './router';
import { Toaster } from './components/toast';
import { applyTheme, useSettings } from './lib/settings';
import { ApiError } from './lib/api';
import { NativeGate } from './features/android';
import { AuthGate } from './components/auth-gate';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      gcTime: 24 * 3600_000, // keep for the last-known-state cache
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
      refetchOnWindowFocus: true,
    },
  },
});

// Last-known state: cached in localStorage so an outage shows data instead of blank screens.
const persister = createSyncStoragePersister({ storage: window.localStorage, key: 'controlarr-cache', throttleTime: 3000 });

function ThemeSync() {
  const theme = useSettings((s) => s.theme);
  const cvd = useSettings((s) => s.cvd);
  useEffect(() => {
    applyTheme(theme, cvd);
    if (theme !== 'system') return;
    const mq = matchMedia('(prefers-color-scheme: light)');
    const on = () => applyTheme(theme, cvd);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [theme, cvd]);
  return null;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister,
        maxAge: 7 * 24 * 3600_000,
        buster: 'v1',
        dehydrateOptions: {
          shouldDehydrateQuery: (q) =>
            q.state.status === 'success' && q.meta?.persist !== false && !String(q.queryKey[1] ?? '').startsWith('release'),
        },
      }}
    >
      <ThemeSync />
      {/* Android app: first-run server address, share intents, notifications (no-op on the web). */}
      <NativeGate router={router}>
        <AuthGate>
          <RouterProvider router={router} />
        </AuthGate>
      </NativeGate>
      <Toaster />
    </PersistQueryClientProvider>
  </StrictMode>,
);
