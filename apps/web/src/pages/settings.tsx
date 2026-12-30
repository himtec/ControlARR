import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  ArrowDown,
  ArrowUp,
  CircleCheck,
  Eye,
  EyeOff,
  Palette,
  Pencil,
  Plug,
  Plus,
  Send,
  Trash2,
  OctagonX,
  Bell,
  Info,
  Zap,
  ScanSearch,
  FileInput,
  Loader2,
} from 'lucide-react';
import { parseDashy } from '../lib/dashy';
import {
  INSTANCE_META,
  INSTANCE_TYPES,
  isArrType,
  NOTIFY_RULES,
  NOTIFY_RULE_LABELS,
  type InstanceInput,
  type InstancePublic,
  type InstanceType,
  type NotifySettingsPublic,
  type TestResult,
  type DiscoveredService,
} from '@controlarr/shared';

interface Preset {
  preset: true;
  type: InstanceType;
  name: string;
  baseUrl: string;
  apiKey?: string;
}
import { api, errorText } from '../lib/api';
import { TYPE_ACCENT, useInstances } from '../lib/instances';
import { HOME_WIDGETS, useSettings, type Cvd, type Theme } from '../lib/settings';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Field, IconButton, Input, Segmented, Select, SectionTitle, Toggle } from '../components/ui';
import { Dot, StatusBadge } from '../components/status';
import { Confirm, Sheet } from '../components/sheet';
import { toast } from '../components/toast';
import { TYPE_ICON, ServiceIcon } from '../components/service-icon';
import { ContainerControlSection, SignIn } from './settings-security';


export function SettingsPage() {
  return (
    <>
      <TopBar title="Settings" />
      <Page className="space-y-8">
        <Services />
        <SignIn />
        <ContainerControlSection />
        <Notifications />
        <Appearance />
        <About />
      </Page>
    </>
  );
}

// ------------------------------------------------------------------ Services

function Services() {
  const { data, isLoading } = useInstances();
  const [editing, setEditing] = useState<InstancePublic | 'new' | Preset | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [dashy, setDashy] = useState(false);
  const [tests, setTests] = useState<Record<string, TestResult | 'pending'>>({});
  const runTest = async (i: InstancePublic) => {
    setTests((t) => ({ ...t, [i.id]: 'pending' }));
    try {
      const r = await api<TestResult>(`/api/instances/${i.id}/test`, { method: 'POST' });
      setTests((t) => ({ ...t, [i.id]: r }));
    } catch (e) {
      setTests((t) => ({ ...t, [i.id]: { ok: false, message: errorText(e) } }));
    }
  };
  useEffect(() => {
    data?.forEach((i) => i.enabled && tests[i.id] === undefined && void runTest(i));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  return (
    <section>
      <SectionTitle
        action={
          <div className="flex gap-1.5">
            <Button size="sm" variant="ghost" icon={ScanSearch} onClick={() => setDiscovering(true)}>Find</Button>
            <Button size="sm" variant="ghost" icon={FileInput} onClick={() => setDashy(true)} className="hidden sm:inline-flex">Dashy</Button>
            <Button size="sm" variant="primary" icon={Plus} onClick={() => setEditing('new')}>Add</Button>
          </div>
        }
      >
        <span className="inline-flex items-center gap-2"><Plug className="size-4 text-accent" /> Services</span>
      </SectionTitle>
      <Card className="divide-y divide-line">
        {isLoading && <div className="p-4 text-sm text-fg-3">Loading…</div>}
        {data?.length === 0 && (
          <div className="p-5 text-sm text-fg-2">
            No services yet. Add <b>Sonarr</b>, <b>Radarr</b>, <b>qBittorrent</b> and <b>Gluetun</b>. API keys and passwords are encrypted on the ControlARR server and never sent back to the browser.
          </div>
        )}
        {data?.map((i) => {
          const t = tests[i.id];
          return (
            <div key={i.id} className={clsx('flex items-center gap-3 px-4 py-3', !i.enabled && 'opacity-55')}>
              <ServiceIcon type={i.type} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  {i.name} <span className="text-[12px] font-normal text-fg-3">{INSTANCE_META[i.type].label}</span>
                </div>
                <div className="truncate font-mono text-[11.5px] text-fg-3">{i.baseUrl}</div>
                <div className="mt-1 text-[12px]">
                  {!i.enabled ? (
                    <span className="text-fg-3">◌ Disabled</span>
                  ) : t === 'pending' || t === undefined ? (
                    <span className="text-fg-3">Testing…</span>
                  ) : t.ok ? (
                    <span className="inline-flex items-center gap-1.5 text-fg-2"><Dot tone="ok" /> {t.message}{t.version ? ` · v${t.version.replace(/^v/, '')}` : ''}{t.latencyMs !== undefined ? ` · ${t.latencyMs} ms` : ''}</span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-err"><Dot tone="err" /> {t.message}{t.hint ? ` — ${t.hint}` : ''}</span>
                  )}
                </div>
              </div>
              {isArrType(i.type) && i.enabled && <PushButton inst={i} />}
              <IconButton icon={Pencil} label={`Edit ${i.name}`} onClick={() => setEditing(i)} />
            </div>
          );
        })}
      </Card>
      <DiscoverSheet open={discovering} onClose={() => setDiscovering(false)} onPick={(p) => { setDiscovering(false); setEditing(p); }} onDashy={() => { setDiscovering(false); setDashy(true); }} />
      <DashyImport open={dashy} onClose={() => setDashy(false)} known={data ?? []} onPick={(p) => { setDashy(false); setEditing(p); }} />
      {editing && (
        <InstanceForm
          initial={editing === 'new' || 'preset' in editing ? undefined : editing}
          preset={editing !== 'new' && 'preset' in editing ? editing : undefined}
          all={data ?? []}
          onClose={() => setEditing(null)}
          onSaved={(i) => void runTest(i)}
        />
      )}
    </section>
  );
}

/** One tap: create a Webhook connection in Sonarr/Radarr/Lidarr/Prowlarr pointing at this gateway. */
function PushButton({ inst, always }: { inst: InstancePublic; always?: boolean }) {
  const local = /^(localhost|127\.)/.test(window.location.hostname);
  const m = useMutation({
    mutationFn: () => api<{ created: boolean }>(`/api/instances/${inst.id}/webhook`, { body: { origin: window.location.origin } }),
    onSuccess: (r) => toast.ok(`${inst.name}: push events ${r.created ? 'enabled' : 'updated'} — imports, grabs and health now arrive instantly`),
    onError: (e) => toast.err(errorText(e)),
  });
  return (
    <Button
      size="sm"
      variant="ghost"
      icon={Zap}
      loading={m.isPending}
      disabled={local}
      title={local ? 'Open ControlARR by its LAN IP to enable push events' : `Create a webhook in ${inst.name} that sends events to ControlARR`}
      onClick={() => m.mutate()}
      className={always ? undefined : 'hidden sm:inline-flex'}
    >
      {always ? 'Enable' : 'Push events'}
    </Button>
  );
}

function InstanceForm({ initial, preset, all, onClose, onSaved }: { initial?: InstancePublic; preset?: Preset; all: InstancePublic[]; onClose: () => void; onSaved: (i: InstancePublic) => void }) {
  const qc = useQueryClient();
  const [type, setType] = useState<InstanceType>(initial?.type ?? preset?.type ?? 'sonarr');
  const meta = INSTANCE_META[type];
  const [name, setName] = useState(initial?.name ?? preset?.name ?? meta.label);
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? preset?.baseUrl ?? '');
  const [insecure, setInsecure] = useState(initial?.options.insecureTls ?? (preset?.type === 'proxmox' || preset?.baseUrl.startsWith('https://192.') || false));
  const [protectedIds, setProtectedIds] = useState((initial?.options.protectedVmids ?? (type === 'proxmox' && !initial ? [102] : [])).join(', '));
  const [accountId, setAccountId] = useState(initial?.options.accountId ?? '');
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [apiKey, setApiKey] = useState(preset?.apiKey ?? '');
  const [username, setUsername] = useState(initial?.username ?? '');
  const [password, setPassword] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [linked, setLinked] = useState(initial?.options.linkedQbitId ?? '');
  const [show, setShow] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);

  // Default name follows the type until the user edits it.
  const onType = (t: InstanceType) => {
    if (!initial && (name === '' || name === INSTANCE_META[type].label)) setName(INSTANCE_META[t].label);
    setType(t);
    setTest(null);
  };

  const input = (): InstanceInput => ({
    type,
    name: name.trim(),
    baseUrl: baseUrl.trim(),
    enabled,
    apiKey: clearKey ? null : apiKey ? apiKey : initial ? undefined : null,
    username: meta.fields.includes('username') ? username : undefined,
    password: password ? password : initial ? undefined : null,
    options: {
      ...(type === 'gluetun' && linked ? { linkedQbitId: linked } : {}),
      ...(baseUrl.trim().startsWith('https') && insecure ? { insecureTls: true } : {}),
      ...(type === 'proxmox'
        ? { protectedVmids: protectedIds.split(/[\s,]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 100) }
        : {}),
      ...(type === 'cloudflare' && accountId.trim() ? { accountId: accountId.trim() } : {}),
    },
  });

  const testM = useMutation({
    mutationFn: () => api<TestResult>(`/api/instances/test${initial ? `?id=${initial.id}` : ''}`, { body: input() as unknown as Record<string, unknown> }),
    onSuccess: setTest,
    onError: (e) => setTest({ ok: false, message: errorText(e) }),
  });
  const save = useMutation({
    mutationFn: () =>
      initial
        ? api<InstancePublic>(`/api/instances/${initial.id}`, { method: 'PUT', body: input() as unknown as Record<string, unknown> })
        : api<InstancePublic>('/api/instances', { body: input() as unknown as Record<string, unknown> }),
    onSuccess: (i) => {
      toast.ok(`${i.name} saved`);
      qc.invalidateQueries();
      onSaved(i);
      onClose();
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const del = useMutation({
    mutationFn: () => api(`/api/instances/${initial!.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.ok('Service removed');
      qc.invalidateQueries();
      onClose();
    },
  });

  const qbits = all.filter((i) => i.type === 'qbittorrent');
  const placeholder = type === 'cloudflare' ? 'https://api.cloudflare.com/client/v4' : type === 'proxmox' ? 'https://192.168.1.5:8006' : `http://192.168.1.20:${meta.defaultPort}`;

  return (
    <Sheet
      open
      onClose={onClose}
      title={initial ? `Edit ${initial.name}` : 'Add service'}
      footer={
        <div className="flex gap-2">
          {initial && <IconButton icon={Trash2} label="Remove service" tone="danger" onClick={() => setConfirmDel(true)} className="border border-line" />}
          <Button className="flex-1" onClick={() => testM.mutate()} loading={testM.isPending} disabled={!baseUrl}>
            Test
          </Button>
          <Button className="flex-1" variant="primary" onClick={() => save.mutate()} loading={save.isPending} disabled={!baseUrl || !name}>
            Save
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {!initial && (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {INSTANCE_TYPES.map((t) => {
              const Icon = TYPE_ICON[t];
              return (
                <button
                  key={t}
                  onClick={() => onType(t)}
                  aria-pressed={type === t}
                  className={clsx('press flex flex-col items-center gap-1.5 rounded-xl border p-3 text-[13px] font-medium', type === t ? 'border-accent bg-accent/12' : 'border-line bg-raised text-fg-2')}
                >
                  <Icon className="size-5" style={{ color: TYPE_ACCENT[t] }} aria-hidden />
                  {INSTANCE_META[t].label}
                </button>
              );
            })}
          </div>
        )}
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={meta.label} />
        </Field>
        <Field label="URL" hint={`IP and port on your LAN, plus the URL base if you set one (e.g. /sonarr). Default port ${meta.defaultPort}.`}>
          <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={placeholder} inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        </Field>
        {meta.fields.includes('apiKey') && (
          <Field
            label={`API key${meta.apiKeyRequired ? '' : ' (optional)'}`}
            hint={
              initial?.hasApiKey && !clearKey ? (
                <span>
                  A key is saved (hidden). Leave empty to keep it.{' '}
                  {!meta.apiKeyRequired && <button className="text-accent" onClick={() => setClearKey(true)}>Remove key</button>}
                </span>
              ) : (
                meta.help
              )
            }
          >
            <div className="relative">
              <Input type={show ? 'text' : 'password'} value={apiKey} onChange={(e) => { setApiKey(e.target.value); setClearKey(false); }} placeholder={initial?.hasApiKey ? '•••••••• saved' : 'Paste API key'} autoComplete="off" spellCheck={false} />
              <button onClick={() => setShow(!show)} aria-label={show ? 'Hide' : 'Show'} className="absolute top-1/2 right-2 -translate-y-1/2 p-1 text-fg-3">
                {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </Field>
        )}
        {meta.fields.includes('username') && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Username">
              <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" autoCapitalize="off" />
            </Field>
            <Field label="Password" hint={initial?.hasPassword ? 'Saved (hidden). Leave empty to keep it.' : undefined}>
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={initial?.hasPassword ? '•••••••• saved' : ''} autoComplete="new-password" />
            </Field>
          </div>
        )}
        {type === 'qbittorrent' && <p className="text-[12px] text-fg-3">{meta.help}</p>}
        {baseUrl.trim().startsWith('https') && (
          <label className="flex items-center justify-between gap-4 text-sm">
            <span>
              <span className="block font-medium">Accept self-signed certificate</span>
              <span className="text-[12px] text-fg-3">Normal for Proxmox on the LAN. Only affects this service.</span>
            </span>
            <Toggle checked={insecure} onChange={setInsecure} label="Accept self-signed certificate" />
          </label>
        )}
        {type === 'proxmox' && (
          <Field label="Protected guests (VMIDs)" hint="ControlARR will never start, stop or reboot these. The guest running ControlARR is always protected.">
            <Input value={protectedIds} onChange={(e) => setProtectedIds(e.target.value)} placeholder="102" inputMode="numeric" />
          </Field>
        )}
        {type === 'cloudflare' && (
          <Field label="Account ID" hint="Cloudflare dashboard → any domain → Overview (right side). Read-only: ControlARR only lists tunnels and Access apps.">
            <Input value={accountId} onChange={(e) => setAccountId(e.target.value)} placeholder="32 hex characters" spellCheck={false} autoCapitalize="off" />
          </Field>
        )}
        {type === 'gluetun' && (
          <Field label="qBittorrent behind this VPN" hint="Used for the coupling check: qBittorrent's external IP must match the VPN IP.">
            <Select value={linked} onChange={(e) => setLinked(e.target.value)}>
              <option value="">{qbits.length === 1 ? `Auto (${qbits[0].name})` : 'None'}</option>
              {qbits.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}
            </Select>
          </Field>
        )}
        <label className="flex items-center justify-between text-sm">
          <span className="font-medium">Enabled</span>
          <Toggle checked={enabled} onChange={setEnabled} label="Enabled" />
        </label>
        {initial && isArrType(initial.type) && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-raised p-3 text-sm">
            <span>
              <span className="block font-medium">Push events</span>
              <span className="text-[12px] text-fg-3">Instant imports, grabs and health alerts (adds a webhook in {initial.name})</span>
            </span>
            <PushButton inst={initial} always />
          </div>
        )}
        {test && (
          <div className={clsx('rounded-xl border p-3 text-sm', test.ok ? 'border-ok/30 bg-ok/10' : 'border-err/30 bg-err/10')}>
            <div className={clsx('flex items-center gap-2 font-semibold', test.ok ? 'text-ok' : 'text-err')}>
              {test.ok ? <CircleCheck className="size-4" /> : <OctagonX className="size-4" />}
              {test.ok ? 'Connected' : 'Failed'}: {test.message}
            </div>
            <div className="mt-1 text-[12.5px] text-fg-2">
              {test.version && <>Version {test.version.replace(/^v/, '')} · </>}
              {test.latencyMs !== undefined && <>{test.latencyMs} ms</>}
              {test.hint && <div className="mt-1">{test.hint}</div>}
            </div>
          </div>
        )}
      </div>
      <Confirm open={confirmDel} onClose={() => setConfirmDel(false)} onConfirm={() => del.mutate()} danger title={`Remove ${initial?.name}?`} confirmLabel="Remove">
        Only removes it from ControlARR. Nothing changes on the service itself.
      </Confirm>
    </Sheet>
  );
}

// ------------------------------------------------------------------ Notifications

function Notifications() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['notify'], queryFn: () => api<NotifySettingsPublic>('/api/notify') });
  const [token, setToken] = useState('');
  const [chat, setChat] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<NotifySettingsPublic>('/api/notify', { method: 'PUT', body }),
    onSuccess: (d) => {
      qc.setQueryData(['notify'], d);
      setToken('');
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const test = useMutation({
    mutationFn: () => api('/api/notify/test', { method: 'POST' }),
    onSuccess: () => toast.ok('Test message sent to Telegram'),
    onError: (e) => toast.err(errorText(e)),
  });
  if (!data) return null;
  return (
    <section>
      <SectionTitle>
        <span className="inline-flex items-center gap-2"><Bell className="size-4 text-accent" /> Notifications</span>
      </SectionTitle>
      <Card className="space-y-4 p-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold">Telegram alerts</div>
            <div className="text-[12.5px] text-fg-3">Browser push needs HTTPS, so on a plain home-network setup alerts go to Telegram.</div>
          </div>
          <Toggle checked={data.telegramEnabled} onChange={(v) => save.mutate({ telegramEnabled: v })} label="Telegram alerts" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Bot token" hint={data.hasTelegramToken ? 'Saved (hidden). Paste a new one to replace it.' : 'From @BotFather.'}>
            <div className="flex gap-2">
              <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={data.hasTelegramToken ? '•••••••• saved' : '123456:ABC…'} autoComplete="off" className="flex-1" />
              <Button disabled={!token} onClick={() => save.mutate({ telegramToken: token })}>Save</Button>
            </div>
          </Field>
          <Field label="Chat ID" hint="Your user or group chat ID.">
            <div className="flex gap-2">
              <Input value={chat ?? data.telegramChatId} onChange={(e) => setChat(e.target.value)} placeholder="-1001234567890" className="flex-1" />
              <Button disabled={chat === null || chat === data.telegramChatId} onClick={() => save.mutate({ telegramChatId: chat })}>Save</Button>
            </div>
          </Field>
        </div>
        <div className="divide-y divide-line rounded-xl border border-line">
          {NOTIFY_RULES.map((r) => (
            <label key={r} className="flex items-center justify-between gap-4 px-3 py-2.5 text-sm">
              <span>{NOTIFY_RULE_LABELS[r]}</span>
              <Toggle size="sm" checked={data.rules[r]} onChange={(v) => save.mutate({ rules: { [r]: v } })} label={NOTIFY_RULE_LABELS[r]} />
            </label>
          ))}
        </div>
        <Button icon={Send} onClick={() => test.mutate()} loading={test.isPending} disabled={!data.hasTelegramToken || !data.telegramChatId}>
          Send test message
        </Button>
      </Card>
    </section>
  );
}

// ------------------------------------------------------------------ Appearance

function Appearance() {
  const s = useSettings();
  const move = (idx: number, dir: -1 | 1) => {
    const list = [...s.homeWidgets];
    const j = idx + dir;
    if (j < 0 || j >= list.length) return;
    [list[idx], list[j]] = [list[j], list[idx]];
    s.set({ homeWidgets: list });
  };
  return (
    <section>
      <SectionTitle>
        <span className="inline-flex items-center gap-2"><Palette className="size-4 text-accent" /> Appearance</span>
      </SectionTitle>
      <Card className="space-y-5 p-4">
        <Field label="Theme">
          <Segmented<Theme>
            value={s.theme}
            onChange={(theme) => s.set({ theme })}
            className="w-full"
            options={[
              { value: 'dark', label: 'Dark' },
              { value: 'amoled', label: 'Black' },
              { value: 'light', label: 'Light' },
              { value: 'system', label: 'System' },
            ]}
          />
        </Field>
        <Field label="Colour vision" hint="Status always uses shape + icon + text as well as colour.">
          <Select value={s.cvd} onChange={(e) => s.set({ cvd: e.target.value as Cvd })}>
            <option value="redgreen">Red-green safe (deuteranopia / protanopia) — default</option>
            <option value="tritan">Blue-yellow safe (tritanopia)</option>
            <option value="contrast">High contrast</option>
          </Select>
          <div className="mt-3 flex flex-wrap gap-2">
            <StatusBadge tone="ok" label="OK" size="sm" />
            <StatusBadge tone="warn" label="Warning" size="sm" />
            <StatusBadge tone="err" label="Error" size="sm" />
            <StatusBadge tone="info" label="Info" size="sm" />
            <StatusBadge tone="muted" label="Unmonitored" size="sm" />
          </div>
        </Field>
        <Field label="Poster size">
          <Segmented
            value={s.posterSize}
            onChange={(posterSize) => s.set({ posterSize })}
            options={[
              { value: 'sm', label: 'Small' },
              { value: 'md', label: 'Medium' },
              { value: 'lg', label: 'Large' },
            ]}
          />
        </Field>
        <div>
          <div className="mb-1.5 text-[13px] font-medium text-fg-2">Home widgets</div>
          <div className="divide-y divide-line rounded-xl border border-line">
            {s.homeWidgets.map((w, idx) => (
              <div key={w.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
                <span className={clsx('flex-1', !w.visible && 'text-fg-3')}>{HOME_WIDGETS[w.id]}</span>
                <IconButton icon={ArrowUp} label="Move up" onClick={() => move(idx, -1)} disabled={idx === 0} className="size-8" />
                <IconButton icon={ArrowDown} label="Move down" onClick={() => move(idx, 1)} disabled={idx === s.homeWidgets.length - 1} className="size-8" />
                <Toggle size="sm" checked={w.visible} label={`Show ${HOME_WIDGETS[w.id]}`} onChange={(v) => s.set({ homeWidgets: s.homeWidgets.map((x) => (x.id === w.id ? { ...x, visible: v } : x)) })} />
              </div>
            ))}
          </div>
        </div>
      </Card>
    </section>
  );
}

function About() {
  const { data } = useQuery({ queryKey: ['gateway-health'], queryFn: () => api<{ version: string }>('/api/health'), meta: { persist: false } });
  return (
    <section>
      <SectionTitle>
        <span className="inline-flex items-center gap-2"><Info className="size-4 text-accent" /> About</span>
      </SectionTitle>
      <Card className="p-4 text-sm text-fg-2">
        <p>
          <b className="text-fg">ControlARR</b> v{data?.version ?? '…'}. Made for a home network: access is limited to the networks listed in the server settings, and it should not be exposed to the internet.
        </p>
        <p className="mt-2 text-[12.5px] text-fg-3">
          Shortcuts: <kbd className="rounded border border-line px-1 font-mono">/</kbd> search, <kbd className="rounded border border-line px-1 font-mono">g</kbd> then
          <kbd className="ml-1 rounded border border-line px-1 font-mono">h</kbd> home, <kbd className="rounded border border-line px-1 font-mono">l</kbd> library,{' '}
          <kbd className="rounded border border-line px-1 font-mono">d</kbd> downloads, <kbd className="rounded border border-line px-1 font-mono">v</kbd> VPN.
        </p>
      </Card>
    </section>
  );
}

// ------------------------------------------------------------------ Discovery & Dashy import

function DiscoverSheet({ open, onClose, onPick, onDashy }: { open: boolean; onClose: () => void; onPick: (p: Preset) => void; onDashy: () => void }) {
  const [subnet, setSubnet] = useState('');
  const scan = useMutation({
    mutationFn: () => api<{ source: string; scanned: number; found: DiscoveredService[] }>('/api/discover', { body: subnet.trim() ? { subnet: subnet.trim() } : {} }),
    onError: (e) => toast.err(errorText(e)),
  });
  const r = scan.data;
  return (
    <Sheet open={open} onClose={onClose} title="Find services" subtitle="Looks for known apps on your Proxmox guests (or your LAN). No passwords or keys are sent.">
      <div className="space-y-4">
        <div className="flex gap-2">
          <Input value={subnet} onChange={(e) => setSubnet(e.target.value)} placeholder="Auto (Proxmox guests) — or e.g. 192.168.1.0/24" className="min-w-0 flex-1" aria-label="Subnet" />
          <Button variant="primary" icon={ScanSearch} loading={scan.isPending} onClick={() => scan.mutate()}>Scan</Button>
        </div>
        {scan.isPending && <p className="flex items-center gap-2 text-sm text-fg-2"><Loader2 className="size-4 animate-spin" /> Checking default ports… (up to ~20 s for a whole subnet)</p>}
        {r && (
          <>
            <p className="text-[12.5px] text-fg-3">Scanned {r.scanned} address{r.scanned === 1 ? '' : 'es'} ({r.source === 'proxmox' ? 'Proxmox guests' : 'subnet'}). Found {r.found.length}.</p>
            <Card className="divide-y divide-line">
              {r.found.map((f) => (
                <div key={f.baseUrl + f.type} className="flex items-center gap-3 px-3 py-2.5">
                  <ServiceIcon type={f.type} size={34} />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold">{INSTANCE_META[f.type].label}{f.version ? <span className="font-normal text-fg-3"> v{f.version}</span> : null}</div>
                    <div className="truncate font-mono text-[11.5px] text-fg-3">{f.baseUrl}{f.guest ? ` · ${f.guest}` : ''}</div>
                  </div>
                  {f.alreadyAdded ? (
                    <StatusBadge tone="ok" label="Added" size="sm" />
                  ) : (
                    <Button size="sm" variant="primary" icon={Plus} onClick={() => onPick({ preset: true, type: f.type, name: f.name, baseUrl: f.baseUrl })}>
                      Add
                    </Button>
                  )}
                </div>
              ))}
              {!r.found.length && <p className="p-4 text-sm text-fg-2">Nothing found on default ports. Services on custom ports can be added by hand.</p>}
            </Card>
          </>
        )}
        <button className="text-[13px] font-medium text-accent" onClick={onDashy}>Or import from Dashy →</button>
      </div>
    </Sheet>
  );
}

function DashyImport({ open, onClose, known, onPick }: { open: boolean; onClose: () => void; known: InstancePublic[]; onPick: (p: Preset) => void }) {
  const [text, setText] = useState('');
  const [withKeys, setWithKeys] = useState(false);
  const [err, setErr] = useState('');
  const [items, setItems] = useState<ReturnType<typeof parseDashy> | null>(null);
  const read = () => {
    try {
      setItems(parseDashy(text));
      setErr('');
    } catch (e) {
      setErr((e as Error).message);
      setItems(null);
    }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Import from Dashy" subtitle="Paste the contents of Dashy's conf.yml (usually /app/user-data/conf.yml). Parsed in your browser.">
      <div className="space-y-3">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={7} placeholder="pageInfo: …&#10;sections:&#10;  - name: Media&#10;    items: …" className="w-full rounded-xl border border-line bg-raised p-3 font-mono text-[12px] outline-none focus:border-accent/60" />
        <label className="flex items-center justify-between gap-4 text-sm">
          <span>
            <span className="block font-medium">Also use API keys found in widgets</span>
            <span className="text-[12px] text-fg-3">They are only put into the add form; nothing is saved until you press Save.</span>
          </span>
          <Toggle checked={withKeys} onChange={setWithKeys} label="Use API keys" />
        </label>
        <Button variant="primary" icon={FileInput} disabled={!text.trim()} onClick={read}>Read services</Button>
        {err && <p className="text-sm text-err">■ {err}</p>}
        {items && (
          <Card className="divide-y divide-line">
            {items.map((it) => {
              const added = known.some((k) => k.type === it.type && k.baseUrl === it.baseUrl);
              return (
                <div key={it.baseUrl + it.type} className="flex items-center gap-3 px-3 py-2.5">
                  <ServiceIcon type={it.type} size={34} />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold">{it.name}</div>
                    <div className="truncate font-mono text-[11.5px] text-fg-3">{it.baseUrl}{it.apiKeyFound ? ' · key found' : ''}</div>
                  </div>
                  {added ? <StatusBadge tone="ok" label="Added" size="sm" /> : <Button size="sm" variant="primary" icon={Plus} onClick={() => onPick({ ...it, apiKey: withKeys ? it.apiKey : undefined })}>Add</Button>}
                </div>
              );
            })}
            {!items.length && <p className="p-4 text-sm text-fg-2">No known services found in that file.</p>}
          </Card>
        )}
      </div>
    </Sheet>
  );
}
