import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Container, KeyRound, Link2, LogOut, MonitorSmartphone, ShieldCheck, Smartphone, Trash2 } from 'lucide-react';
import type { ContainerControl, SessionInfo } from '@controlarr/shared';
import { api, errorText } from '../lib/api';
import { signOut, useAuthStatus, useRefreshAuth } from '../lib/auth';
import { CONTROL_KEY, useContainerControl } from '../lib/containers';
import { relative } from '../lib/format';
import { Button, Card, Field, IconButton, Input, SectionTitle, Toggle } from '../components/ui';
import { Confirm, Sheet } from '../components/sheet';
import { toast } from '../components/toast';

// ------------------------------------------------------------------ Sign-in

export function SignIn() {
  const qc = useQueryClient();
  const status = useAuthStatus();
  const refresh = useRefreshAuth();
  const s = status.data;
  const sessions = useQuery({
    queryKey: ['auth-sessions'],
    queryFn: () => api<SessionInfo[]>('/api/auth/sessions'),
    enabled: Boolean(s?.enabled && s.loggedIn),
    meta: { persist: false },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/api/auth/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['auth-sessions'] }),
    onError: (e) => toast.err(errorText(e)),
  });
  const [changing, setChanging] = useState(false);
  const [toggling, setToggling] = useState(false);
  if (!s) return null;

  return (
    <section>
      <SectionTitle>
        <span className="inline-flex items-center gap-2">
          <ShieldCheck className="size-4 text-accent" /> Sign-in
        </span>
      </SectionTitle>
      <Card className="space-y-4 p-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold">Require a password</div>
            <div className="text-[12.5px] text-fg-3">
              {s.fixed
                ? `Fixed ${s.enabled ? 'on' : 'off'} by the CONTROLARR_AUTH setting on the server.`
                : s.enabled
                  ? 'On. Browsers, the Android app, its widget and its background checks all sign in.'
                  : 'Off. Anyone on the allowed networks can use ControlARR, and container control is unavailable.'}
            </div>
          </div>
          <Toggle checked={s.enabled} disabled={s.fixed} onChange={() => setToggling(true)} label="Require a password" />
        </div>
        {!s.passwordSet && (
          <p className="rounded-xl border border-line bg-raised p-3 text-[12.5px] leading-relaxed text-fg-2">
            ▲ No password exists yet. Set one on the server with <code className="font-mono">controlarr set-password</code>; it cannot be chosen from here.
          </p>
        )}
        {s.enabled && s.loggedIn && (
          <>
            <div className="flex flex-wrap gap-2">
              <Button icon={KeyRound} onClick={() => setChanging(true)}>
                Change password
              </Button>
              <Button icon={LogOut} onClick={() => signOut(qc)}>
                Sign out
              </Button>
            </div>
            <div>
              <div className="mb-2 text-[13px] font-medium text-fg-2">Signed-in devices</div>
              <div className="divide-y divide-line rounded-xl border border-line">
                {(sessions.data ?? []).map((d) => (
                  <div key={d.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                    {d.kind === 'app' ? <Smartphone className="size-4 shrink-0 text-fg-3" aria-hidden /> : <MonitorSmartphone className="size-4 shrink-0 text-fg-3" aria-hidden />}
                    <div className="min-w-0 flex-1">
                      <div className="truncate">
                        {d.label}
                        {d.current && <span className="ml-2 rounded bg-raised px-1.5 py-0.5 text-[11px] font-medium text-fg-2">this device</span>}
                      </div>
                      <div className="text-[12px] text-fg-3">
                        {d.kind === 'app' ? 'Android app' : 'Browser'} · last used {relative(d.lastSeen)}
                      </div>
                    </div>
                    {!d.current && <IconButton icon={Trash2} label={`Sign out ${d.label}`} tone="danger" onClick={() => revoke.mutate(d.id)} />}
                  </div>
                ))}
                {sessions.data?.length === 0 && <div className="px-3 py-2.5 text-sm text-fg-3">No devices.</div>}
              </div>
            </div>
          </>
        )}
      </Card>
      <ChangePassword open={changing} onClose={() => setChanging(false)} />
      <ToggleLogin open={toggling} turnOn={!s.enabled} onClose={() => setToggling(false)} onDone={refresh} />
    </section>
  );
}

function ChangePassword({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const close = () => {
    setCurrent('');
    setNext('');
    setAgain('');
    onClose();
  };
  const save = useMutation({
    mutationFn: () => api('/api/auth/password', { body: { current, next } }),
    onSuccess: () => {
      toast.ok('Password changed. Other devices were signed out.');
      void qc.invalidateQueries({ queryKey: ['auth-sessions'] });
      close();
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const mismatch = again.length > 0 && next !== again;
  return (
    <Sheet open={open} onClose={close} title="Change password" subtitle="Every other device is signed out.">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!mismatch) save.mutate();
        }}
      >
        <Field label="Current password">
          <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
        </Field>
        <Field label="New password" hint="At least 8 characters.">
          <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
        </Field>
        <Field label="Repeat the new password" hint={mismatch ? '✕ The two entries are different.' : undefined}>
          <Input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" aria-invalid={mismatch} />
        </Field>
        <Button type="submit" variant="primary" className="w-full" loading={save.isPending} disabled={!current || next.length < 8 || next !== again}>
          Change password
        </Button>
      </form>
    </Sheet>
  );
}

function ToggleLogin({ open, turnOn, onClose, onDone }: { open: boolean; turnOn: boolean; onClose: () => void; onDone: () => unknown }) {
  const qc = useQueryClient();
  const [password, setPassword] = useState('');
  const save = useMutation({
    mutationFn: () => api('/api/auth/enabled', { method: 'PUT', body: { enabled: turnOn, password } }),
    onSuccess: async () => {
      setPassword('');
      onClose();
      toast.ok(turnOn ? 'Password login is on' : 'Password login is off');
      await onDone();
      void qc.invalidateQueries({ queryKey: CONTROL_KEY });
    },
    onError: (e) => toast.err(errorText(e)),
  });
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={turnOn ? 'Turn the password login on' : 'Turn the password login off?'}
      subtitle={turnOn ? 'Enter the password to confirm.' : 'Anyone on the allowed networks will be able to use ControlARR. Container control is switched off with it.'}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Password">
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </Field>
        <Button type="submit" variant={turnOn ? 'primary' : 'danger'} className="w-full" loading={save.isPending} disabled={!password}>
          {turnOn ? 'Turn on' : 'Turn off'}
        </Button>
      </form>
    </Sheet>
  );
}

// ------------------------------------------------------------------ Container control

export function ContainerControlSection() {
  const qc = useQueryClient();
  const control = useContainerControl();
  const [confirmOn, setConfirmOn] = useState(false);
  const [pairing, setPairing] = useState(false);
  const refreshAll = (d?: ContainerControl) => {
    if (d) qc.setQueryData(CONTROL_KEY, d);
    void qc.invalidateQueries({ queryKey: CONTROL_KEY });
    void qc.invalidateQueries({ queryKey: ['instances'] });
  };
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api<ContainerControl>('/api/containers/settings', { method: 'PUT', body: { enabled } }),
    onSuccess: (d) => refreshAll(d),
    onError: (e) => toast.err(errorText(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/instances/${id}`, { method: 'DELETE' }),
    onSuccess: () => refreshAll(),
    onError: (e) => toast.err(errorText(e)),
  });
  const c = control.data;
  if (!c) return null;
  const usable = c.localAvailable || c.helpers.length > 0;

  return (
    <section>
      <SectionTitle>
        <span className="inline-flex items-center gap-2">
          <Container className="size-4 text-accent" /> Container control
        </span>
      </SectionTitle>
      <Card className="space-y-4 p-4">
        {!c.loginOk && (
          <p className="rounded-xl border border-line bg-raised p-3 text-[12.5px] leading-relaxed text-fg-2">
            ▲ Container control needs the password login. Turn the login on (and set a password) first.
          </p>
        )}
        {usable ? (
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold">Let ControlARR control Docker containers</div>
              <div className="text-[12.5px] leading-snug text-fg-3">
                Container health, restart, and re-attaching qBittorrent to Gluetun. Nothing else: no stop, remove, pull or shell.
                {c.localAvailable && ' Uses the helper process on this machine.'}
              </div>
            </div>
            <Toggle checked={c.enabled && c.loginOk} disabled={!c.loginOk || toggle.isPending} onChange={(v) => (v ? setConfirmOn(true) : toggle.mutate(false))} label="Container control" />
          </div>
        ) : (
          <p className="text-sm text-fg-2">
            This install has no access to Docker, so there is nothing to switch on here. If your media apps run in Docker on another machine, start a ControlARR helper there and pair it below.
          </p>
        )}
        {c.helpers.length > 0 && (
          <div className="divide-y divide-line rounded-xl border border-line">
            {c.helpers.map((h) => (
              <div key={h.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                <Container className="size-4 shrink-0 text-fg-3" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="truncate">{h.name}</div>
                  <div className="truncate text-[12px] text-fg-3">{h.local ? 'Helper on this machine' : `Paired helper · ${h.address}`}</div>
                </div>
                <IconButton icon={Trash2} label={`Remove ${h.name}`} tone="danger" onClick={() => remove.mutate(h.id)} />
              </div>
            ))}
          </div>
        )}
        <Button icon={Link2} onClick={() => setPairing(true)} disabled={!c.loginOk}>
          Pair a helper on another machine
        </Button>
      </Card>
      <Confirm
        open={confirmOn}
        onClose={() => setConfirmOn(false)}
        onConfirm={() => {
          setConfirmOn(false);
          toggle.mutate(true);
        }}
        title="Turn container control on?"
        confirmLabel="Turn on"
      >
        Anyone who can sign in to ControlARR will be able to restart containers on the machine that runs the helper. The helper itself has full access to Docker there, which is the same as administrator access to that machine. ControlARR
        only ever asks it for the four actions listed in the README.
      </Confirm>
      <PairSheet open={pairing} onClose={() => setPairing(false)} onDone={() => refreshAll()} />
    </section>
  );
}

function PairSheet({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const pair = useMutation({
    mutationFn: () => api('/api/containers/pair', { body: { address, code, ...(name.trim() ? { name: name.trim() } : {}) } }),
    onSuccess: () => {
      toast.ok('Helper paired');
      setAddress('');
      setCode('');
      setName('');
      onDone();
      onClose();
    },
    onError: (e) => toast.err(errorText(e)),
  });
  return (
    <Sheet open={open} onClose={onClose} title="Pair a helper" subtitle="For media apps that run in Docker on a different machine from ControlARR.">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          pair.mutate();
        }}
      >
        <ol className="list-decimal space-y-1 pl-5 text-[13px] leading-relaxed text-fg-2">
          <li>On the machine that runs your media apps, start ControlARR in helper mode (see the README, “Helper on another machine”).</li>
          <li>
            It prints a one-time pairing code when it starts. For a new one, run <code className="font-mono text-[12px]">controlarr helper pair-code</code> there.
          </li>
          <li>Enter that machine’s address and the code here. The code works once and for 15 minutes.</li>
        </ol>
        <Field label="Helper address" hint="Port 8456 is used unless you add another.">
          <Input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="192.168.1.20" autoCapitalize="none" autoCorrect="off" />
        </Field>
        <Field label="Pairing code">
          <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="ABCD-2345" autoCapitalize="characters" autoCorrect="off" autoComplete="off" className="font-mono" />
        </Field>
        <Field label="Name (optional)">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Media server" />
        </Field>
        <Button type="submit" variant="primary" className="w-full" loading={pair.isPending} disabled={!address.trim() || code.replace(/[^A-Za-z0-9]/g, '').length < 8}>
          Pair
        </Button>
      </form>
    </Sheet>
  );
}
