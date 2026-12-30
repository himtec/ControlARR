import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { KeyRound, Lock, RefreshCw } from 'lucide-react';
import { AUTH_EVENT, errorText, sessionToken } from '../lib/api';
import { forgetSession, signIn, useAuthStatus, useRefreshAuth } from '../lib/auth';
import { Button, Card, Field, Input } from './ui';

/**
 * Shows the app only to someone who is signed in (or when the login is switched off).
 * Wraps the router in main.tsx.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const status = useAuthStatus();
  const refresh = useRefreshAuth();
  const qc = useQueryClient();

  // Any request can find out that the session is over (signed out elsewhere, password changed).
  useEffect(() => {
    const on = () => {
      if (sessionToken()) void forgetSession(qc);
      else void refresh();
    };
    window.addEventListener(AUTH_EVENT, on);
    return () => window.removeEventListener(AUTH_EVENT, on);
  }, [qc, refresh]);

  const s = status.data;
  if (!s) {
    // Server unreachable (the app has its own offline view with the last known state), or a
    // server from before the login existed. Any later request that needs a session closes the gate.
    if (status.isError) return <>{children}</>;
    return <div className="grid min-h-dvh place-items-center bg-bg" />;
  }
  if (!s.enabled || s.loggedIn) return <>{children}</>;
  return (
    <div className="pt-safe grid min-h-dvh place-items-center bg-bg px-4 py-10">
      <div className="w-full max-w-sm space-y-5">
        <div className="flex items-center gap-3">
          <img src="/icon.svg" alt="" className="size-12 rounded-2xl" />
          <div>
            <h1 className="text-xl font-bold tracking-tight">ControlARR</h1>
            <p className="text-sm text-fg-2">{s.passwordSet ? 'Sign in to continue.' : 'One step left on the server.'}</p>
          </div>
        </div>
        {s.passwordSet ? <SignInForm onDone={refresh} /> : <NoPassword onRetry={refresh} checking={status.isFetching} />}
      </div>
    </div>
  );
}

function SignInForm({ onDone }: { onDone: () => unknown }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await signIn(password);
      setPassword('');
      await onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-4">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Password">
          <Input icon={Lock} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus aria-invalid={Boolean(error)} />
        </Field>
        {error && (
          <p role="alert" className="text-[13px] text-err">
            ✕ {error}
          </p>
        )}
        <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!password}>
          Sign in
        </Button>
        <p className="text-[12.5px] leading-snug text-fg-3">
          Forgot it? It can only be reset on the server itself, with <code className="font-mono">controlarr set-password</code>.
        </p>
      </form>
    </Card>
  );
}

/** A fresh server without a password. It cannot be chosen from here, on purpose. */
function NoPassword({ onRetry, checking }: { onRetry: () => unknown; checking: boolean }) {
  return (
    <Card className="space-y-3 p-4 text-sm text-fg-2">
      <div className="flex items-center gap-2 font-semibold text-fg">
        <KeyRound className="size-4 text-accent" aria-hidden /> No password has been set yet
      </div>
      <p>The first password is chosen on the server, not in the browser, so that nobody else on your network can claim ControlARR before you do.</p>
      <div className="space-y-2 text-[13px]">
        <p className="text-fg-3">Docker:</p>
        <pre className="overflow-x-auto rounded-lg bg-raised p-2 font-mono text-[12px] text-fg">docker exec -it controlarr controlarr set-password</pre>
        <p className="text-fg-3">Installed without Docker:</p>
        <pre className="overflow-x-auto rounded-lg bg-raised p-2 font-mono text-[12px] text-fg">sudo controlarr set-password</pre>
      </div>
      <Button icon={RefreshCw} onClick={() => onRetry()} loading={checking} className="w-full">
        I have set it
      </Button>
    </Card>
  );
}
