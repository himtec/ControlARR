import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Bot, CalendarClock, Check, Clock, Copy, Eye, EyeOff, HardDrive, KeyRound, Lightbulb, Plus, Send, Settings2, Sparkles, Wrench, X, type LucideIcon } from 'lucide-react';
import {
  GOALS,
  GOAL_LABELS,
  type AdvisorHistoryResponse,
  type AdvisorResponse,
  type AdvisorSettings,
  type AiPayload,
  type AiRunResponse,
  type AiSettingsPublic,
  type DigestResponse,
  type DigestSettings,
  type Goal,
  type Suggestion,
  type SuggestionType,
} from '@controlarr/shared';
import { api, errorText } from '../lib/api';
import { bytes } from '../lib/format';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Chip, Empty, Field, Input, Select, SectionTitle, Skeleton, Toggle } from '../components/ui';
import { StatusBadge, type Tone } from '../components/status';
import { Confirm, Sheet } from '../components/sheet';
import { toast } from '../components/toast';

export function useAdvisor() {
  return useQuery({ queryKey: ['advisor'], queryFn: () => api<AdvisorResponse>('/api/advisor'), refetchInterval: 120_000, staleTime: 60_000 });
}

const TYPE_META: Record<SuggestionType, { label: string; icon: LucideIcon; tone: Tone }> = {
  fix: { label: 'Fix', icon: Wrench, tone: 'err' },
  improve: { label: 'Improve', icon: Sparkles, tone: 'warn' },
  add: { label: 'Add', icon: Plus, tone: 'info' },
  info: { label: 'Info', icon: Lightbulb, tone: 'muted' },
};

const IMPACT_LABEL = { critical: 'Critical', high: 'High impact', medium: 'Medium', low: 'Low' };

function copy(text: string) {
  if (navigator.clipboard && window.isSecureContext) void navigator.clipboard.writeText(text);
  else {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast.ok('Copied');
}

export function SuggestionCard({ s, onSetup, compact }: { s: Suggestion; onSetup?: (s: Suggestion) => void; compact?: boolean }) {
  const qc = useQueryClient();
  const meta = TYPE_META[s.type];
  const setStatus = useMutation({
    mutationFn: (status: Suggestion['status']) => api(`/api/advisor/${s.id}/status`, { body: { status, days: 30 } }),
    onSuccess: (_d, st) => {
      toast.ok(st === 'snoozed' ? 'Snoozed for 30 days' : st === 'dismissed' ? 'Dismissed' : st === 'have' ? 'Marked as done' : 'Restored');
      qc.invalidateQueries({ queryKey: ['advisor'] });
    },
    onError: (e) => toast.err(errorText(e)),
  });
  return (
    <Card className={clsx('p-4', s.status !== 'open' && 'opacity-60', s.impact === 'critical' && s.status === 'open' && 'border-err/40')}>
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusBadge tone={meta.tone} icon={meta.icon} label={meta.label} size="sm" />
        <span className="text-[12px] text-fg-3">
          {IMPACT_LABEL[s.impact]} · {s.effort}
        </span>
        {s.status !== 'open' && <StatusBadge tone="muted" label={s.status === 'snoozed' ? 'Snoozed' : s.status === 'have' ? 'Done' : 'Dismissed'} size="sm" />}
      </div>
      <h3 className="mt-2 text-[15px] leading-snug font-semibold">{s.title}</h3>
      <p className="mt-1 text-[13px] leading-relaxed text-fg-2">
        <b className="text-fg">Why: </b>
        {s.why}
      </p>
      {!compact && (
        <p className="mt-1 text-[13px] leading-relaxed text-fg-2">
          <b className="text-fg">Benefit: </b>
          {s.benefit}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {s.setup && onSetup && <Button size="sm" variant="primary" onClick={() => onSetup(s)}>View setup</Button>}
        {s.link && (
          <Link to={s.link.to}>
            <Button size="sm">{s.link.label}</Button>
          </Link>
        )}
        {!compact &&
          (s.status === 'open' ? (
            <>
              <Button size="sm" variant="ghost" icon={Clock} onClick={() => setStatus.mutate('snoozed')}>Snooze</Button>
              <Button size="sm" variant="ghost" icon={Check} onClick={() => setStatus.mutate('have')}>Have it</Button>
              <Button size="sm" variant="ghost" icon={X} onClick={() => setStatus.mutate('dismissed')}>Dismiss</Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setStatus.mutate('open')}>Restore</Button>
          ))}
      </div>
    </Card>
  );
}

export function SetupSheet({ s, onClose }: { s: Suggestion | null; onClose: () => void }) {
  return (
    <Sheet open={Boolean(s)} onClose={onClose} title={s?.title} subtitle={s ? `${TYPE_META[s.type].label} · ${s.effort}` : undefined} size="lg">
      {s?.setup && (
        <div className="space-y-4">
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-fg-2">
            {s.setup.steps.map((st, i) => <li key={i}>{st}</li>)}
          </ol>
          {s.setup.compose && (
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[13px] font-medium text-fg-2">docker-compose snippet</span>
                <Button size="sm" variant="ghost" icon={Copy} onClick={() => copy(s.setup!.compose!)}>Copy</Button>
              </div>
              <pre className="overflow-x-auto rounded-xl border border-line bg-bg p-3 font-mono text-[11.5px] leading-relaxed">{s.setup.compose}</pre>
              <p className="mt-1.5 text-[12px] text-fg-3">Replace the &lt;…&gt; placeholders. API keys are never filled in by ControlARR.</p>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

function GoalsCard({ settings, onSaved }: { settings: AdvisorSettings; onSaved: () => void }) {
  const [goals, setGoals] = useState<Set<Goal>>(new Set(settings.goals));
  const save = useMutation({
    mutationFn: () => api('/api/advisor/settings', { method: 'PUT', body: { goals: [...goals], answered: true } }),
    onSuccess: onSaved,
    onError: (e) => toast.err(errorText(e)),
  });
  return (
    <Card className="border-accent/40 p-4">
      <h2 className="text-[15px] font-semibold">What matters most in your homelab?</h2>
      <p className="mt-1 text-[13px] text-fg-2">Pick any. Suggestions that match rank higher. You can change this later.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {GOALS.map((g) => (
          <Chip
            key={g}
            active={goals.has(g)}
            onClick={() =>
              setGoals((s) => {
                const n = new Set(s);
                if (n.has(g)) n.delete(g);
                else n.add(g);
                return n;
              })
            }
          >
            {goals.has(g) ? '✓ ' : ''}
            {GOAL_LABELS[g]}
          </Chip>
        ))}
      </div>
      <Button variant="primary" className="mt-4" loading={save.isPending} onClick={() => save.mutate()}>Save goals</Button>
    </Card>
  );
}

function DefaultsSheet({ open, onClose, settings }: { open: boolean; onClose: () => void; settings: AdvisorSettings }) {
  const qc = useQueryClient();
  const [v, setV] = useState(settings);
  const save = useMutation({
    mutationFn: () => api('/api/advisor/settings', { method: 'PUT', body: { tz: v.tz, puid: v.puid, pgid: v.pgid, dataPath: v.dataPath, configPath: v.configPath, network: v.network } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['advisor'] });
      onClose();
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const f = (k: keyof AdvisorSettings, label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <Input value={String(v[k])} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
    </Field>
  );
  return (
    <Sheet open={open} onClose={onClose} title="Setup defaults" subtitle="Used to fill in compose snippets." size="sm" footer={<Button variant="primary" className="w-full" loading={save.isPending} onClick={() => save.mutate()}>Save</Button>}>
      <div className="space-y-3">
        {f('tz', 'Timezone')}
        <div className="grid grid-cols-2 gap-3">
          {f('puid', 'PUID')}
          {f('pgid', 'PGID')}
        </div>
        {f('dataPath', 'Data path', 'The single /data mount shared by downloads and media.')}
        {f('configPath', 'Config folder', 'Where container configs live, e.g. /opt/media/config.')}
        {f('network', 'Docker network')}
      </div>
    </Sheet>
  );
}

export function AdvisorPage() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useAdvisor();
  const [type, setType] = useState<SuggestionType | 'all'>('all');
  const [showHidden, setShowHidden] = useState(false);
  const [setup, setSetup] = useState<Suggestion | null>(null);
  const [defaults, setDefaults] = useState(false);
  const [editGoals, setEditGoals] = useState(false);
  const list = useMemo(
    () => (data?.suggestions ?? []).filter((s) => (showHidden ? s.status !== 'open' : s.status === 'open')).filter((s) => type === 'all' || s.type === type),
    [data, type, showHidden],
  );
  const open = (data?.suggestions ?? []).filter((s) => s.status === 'open');
  const hidden = (data?.suggestions ?? []).length - open.length;
  const count = (t: SuggestionType) => open.filter((s) => s.type === t).length;

  return (
    <>
      <TopBar back="/more" title="Advisor" actions={<Button size="sm" variant="ghost" icon={Settings2} onClick={() => setDefaults(true)}>Defaults</Button>} />
      <Page className="space-y-4">
        <p className="text-[13px] text-fg-2">
          Suggestions for your homelab, based on what ControlARR can see. Each one shows the evidence. Nothing is changed automatically.
        </p>
        {data && (!data.settings.answered || editGoals) && (
          <GoalsCard
            settings={data.settings}
            onSaved={() => {
              setEditGoals(false);
              qc.invalidateQueries({ queryKey: ['advisor'] });
            }}
          />
        )}
        {data?.settings.answered && !editGoals && (
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-fg-3">
            Goals: {data.settings.goals.length ? data.settings.goals.map((g) => GOAL_LABELS[g]).join(', ') : 'none'}
            <button className="font-medium text-accent" onClick={() => setEditGoals(true)}>Change</button>
          </div>
        )}
        <div className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4">
          <Chip active={type === 'all'} onClick={() => setType('all')} count={open.length}>All</Chip>
          {(['fix', 'improve', 'add', 'info'] as SuggestionType[]).map((t) => (
            <Chip key={t} active={type === t} onClick={() => setType(t)} count={count(t)} icon={TYPE_META[t].icon}>{TYPE_META[t].label}</Chip>
          ))}
          {hidden > 0 && <Chip active={showHidden} onClick={() => setShowHidden(!showHidden)} icon={showHidden ? EyeOff : Eye} count={hidden}>Hidden</Chip>}
        </div>
        {isLoading && <Skeleton className="h-60 rounded-[var(--radius-card)]" />}
        {error && <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>}
        {data && !list.length && <Empty icon={Sparkles} title={showHidden ? 'Nothing hidden' : 'Nothing to suggest'}>{showHidden ? '' : 'Your homelab looks good from here.'}</Empty>}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">{list.map((s) => <SuggestionCard key={s.id} s={s} onSetup={setSetup} />)}</div>
        <SectionTitle className="!mt-8">More from the Advisor</SectionTitle>
        <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
          <HistoryCard />
          <DigestCard />
          <AiCard />
        </div>
      </Page>
      <SetupSheet s={setup} onClose={() => setSetup(null)} />
      {data && <DefaultsSheet key={String(defaults)} open={defaults} onClose={() => setDefaults(false)} settings={data.settings} />}
    </>
  );
}

// ------------------------------------------------------------------ Advisor v2: usage history

const diskName = (p: string) => (p.startsWith('pve:') ? `Proxmox · ${p.slice(4)}` : p);

/** Free-space trend: one point per day. Line + dots, no colour meaning. */
function FreeSpark({ points }: { points: number[] }) {
  const w = 120;
  const h = 28;
  if (points.length < 2) return null;
  const max = Math.max(...points);
  const min = Math.min(...points);
  const span = max - min;
  const xy = points.map((v, i) => [(i / (points.length - 1)) * w, span ? h - 3 - ((v - min) / span) * (h - 6) : h / 2] as const);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-7 w-[120px] shrink-0" aria-hidden preserveAspectRatio="none">
      <path d={xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')} fill="none" stroke="var(--accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      <circle cx={xy[xy.length - 1][0]} cy={xy[xy.length - 1][1]} r="2.5" fill="var(--accent)" />
    </svg>
  );
}

function HistoryCard() {
  const { data } = useQuery({ queryKey: ['advisor-history'], queryFn: () => api<AdvisorHistoryResponse>('/api/advisor/history'), staleTime: 300_000 });
  const samples = data?.samples ?? [];
  const paths = Object.keys(samples[samples.length - 1]?.disks ?? {});
  return (
    <Card className="min-w-0 p-4">
      <div className="flex items-center gap-2">
        <HardDrive className="size-4 text-fg-3" aria-hidden />
        <h3 className="text-[15px] font-semibold">History · free disk space</h3>
      </div>
      {samples.length < 2 ? (
        <p className="mt-2 text-[13px] text-fg-2">
          Collecting usage history: one sample a day{samples.length ? ' (1 so far)' : ''}. Forecasts appear after 3 days.
        </p>
      ) : (
        <ul className="mt-3 space-y-3">
          {paths.map((p) => {
            const pts = samples.filter((s) => s.disks[p]).map((s) => s.disks[p].free);
            const last = samples[samples.length - 1].disks[p];
            const f = data?.forecasts.find((x) => x.path === p);
            return (
              <li key={p} className="flex min-w-0 items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-[12.5px]">{diskName(p)}</div>
                  <div className="truncate text-[12px] text-fg-3">
                    {bytes(last.free)} free of {bytes(last.total)} · {pts.length} days
                  </div>
                  <div className="mt-1">
                    {f?.daysToFull != null ? (
                      <StatusBadge tone={f.daysToFull <= 14 ? 'err' : 'warn'} label={`Full in ~${f.daysToFull} days`} size="sm" />
                    ) : f ? (
                      <StatusBadge tone="ok" label="Not filling up" size="sm" />
                    ) : (
                      <StatusBadge tone="muted" label="Needs 3 days" size="sm" />
                    )}
                  </div>
                </div>
                <FreeSpark points={pts} />
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------ Advisor v2: weekly digest

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

function DigestCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['advisor-digest'], queryFn: () => api<DigestResponse>('/api/advisor/digest') });
  const [confirm, setConfirm] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const save = useMutation({
    mutationFn: (patch: Partial<DigestSettings>) => api<DigestResponse>('/api/advisor/digest', { method: 'PUT', body: patch }),
    onSuccess: (d) => qc.setQueryData(['advisor-digest'], d),
    onError: (e) => toast.err(errorText(e)),
  });
  const send = useMutation({
    mutationFn: () => api('/api/advisor/digest/send', { method: 'POST' }),
    onSuccess: () => {
      setConfirm(false);
      toast.ok('Digest sent to Telegram');
      qc.invalidateQueries({ queryKey: ['advisor-digest'] });
    },
    onError: (e) => {
      setConfirm(false);
      toast.err(errorText(e));
    },
  });
  const s = data?.settings;
  return (
    <Card className="min-w-0 p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <CalendarClock className="size-4 shrink-0 text-fg-3" aria-hidden />
          <h3 className="truncate text-[15px] font-semibold">Weekly digest</h3>
        </div>
        {s && <Toggle checked={s.enabled} onChange={(v) => save.mutate({ enabled: v })} label="Send a weekly digest" />}
      </div>
      <p className="mt-1 text-[13px] text-fg-2">Open fixes, top suggestions, imports, VPN drops and the disk forecast, once a week to your Telegram chat.</p>
      {s && (
        <>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <Field label="Day">
              <Select value={s.weekday} onChange={(e) => save.mutate({ weekday: Number(e.target.value) })} aria-label="Digest day">
                {WEEKDAY_NAMES.map((d, i) => <option key={d} value={i}>{d}</option>)}
              </Select>
            </Field>
            <Field label="Time">
              <Select value={s.hour} onChange={(e) => save.mutate({ hour: Number(e.target.value) })} aria-label="Digest time">
                {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
              </Select>
            </Field>
          </div>
          <p className="mt-2 text-[12px] text-fg-3">
            {s.enabled ? `Every ${WEEKDAY_NAMES[s.weekday]} at ${hourLabel(s.hour)}` : 'Off'} · {data.tz}
            {s.lastSentAt ? ` · last sent ${new Date(s.lastSentAt).toLocaleString()}` : ''}
          </p>
          {!data.telegramReady && (
            <p className="mt-2 text-[12.5px] text-warn">
              ▲ Telegram isn’t set up yet.{' '}
              <Link to="/settings" className="font-medium underline">Settings → Notifications</Link>
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" icon={Send} disabled={!data.telegramReady} onClick={() => setConfirm(true)}>Send now</Button>
            <Button size="sm" variant="ghost" icon={showPreview ? EyeOff : Eye} onClick={() => setShowPreview(!showPreview)}>{showPreview ? 'Hide preview' : 'Preview'}</Button>
          </div>
          {showPreview && <pre className="mt-3 rounded-xl border border-line bg-bg p-3 text-[12px] leading-relaxed break-words whitespace-pre-wrap">{data.preview}</pre>}
        </>
      )}
      <Confirm open={confirm} onClose={() => setConfirm(false)} onConfirm={() => send.mutate()} loading={send.isPending} title="Send the digest now?" confirmLabel="Send to Telegram">
        This sends the digest text to your Telegram chat, which is outside your LAN. It includes suggestion titles, counts and disk names.
      </Confirm>
    </Card>
  );
}

// ------------------------------------------------------------------ Advisor v2: optional AI mode

function AiCard() {
  const qc = useQueryClient();
  const { data: s } = useQuery({ queryKey: ['advisor-ai'], queryFn: () => api<AiSettingsPublic>('/api/advisor/ai') });
  const [key, setKey] = useState('');
  const [model, setModel] = useState<string | null>(null);
  const [preview, setPreview] = useState<AiPayload | null>(null);
  const [answer, setAnswer] = useState<AiRunResponse | null>(null);
  const save = useMutation({
    mutationFn: (patch: { enabled?: boolean; model?: string; apiKey?: string | null }) => api<AiSettingsPublic>('/api/advisor/ai', { method: 'PUT', body: patch }),
    onSuccess: (d, patch) => {
      qc.setQueryData(['advisor-ai'], d);
      if (patch.apiKey !== undefined) {
        setKey('');
        toast.ok(patch.apiKey ? 'Key saved' : 'Key removed');
      }
      if (patch.model !== undefined) setModel(null);
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const loadPreview = useMutation({
    mutationFn: () => api<AiPayload>('/api/advisor/ai/preview', { method: 'POST' }),
    onSuccess: (p) => {
      setPreview(p);
      setAnswer(null);
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const run = useMutation({
    mutationFn: () => api<AiRunResponse>('/api/advisor/ai/run', { method: 'POST' }),
    onSuccess: setAnswer,
    onError: (e) => toast.err(errorText(e)),
  });
  if (!s) return <Skeleton className="h-40 rounded-[var(--radius-card)]" />;
  const canSend = s.enabled && s.hasKey && Boolean(preview);
  return (
    <Card className="min-w-0 p-4 lg:col-span-2">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Bot className="size-4 shrink-0 text-fg-3" aria-hidden />
          <h3 className="truncate text-[15px] font-semibold">AI ideas (optional)</h3>
        </div>
        <Toggle checked={s.enabled} onChange={(v) => save.mutate({ enabled: v })} label="AI mode" />
      </div>
      <p className="mt-1 text-[13px] text-fg-2">
        Off by default. With your own Claude API key, ControlARR can send an <b className="text-fg">anonymised</b> summary (service types, versions, counts, suggestion titles, goals — no IPs, hostnames, URLs, usernames, titles, paths or keys) and show free-form ideas. Nothing is sent until you press “Send to Claude”.
      </p>
      {s.enabled && (
        <div className="mt-3 space-y-3">
          <Field label="Claude API key" hint="Stored encrypted on the server. It is never shown again or sent to the browser.">
            {s.hasKey ? (
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone="ok" icon={KeyRound} label="Key saved" size="sm" />
                <Button size="sm" variant="ghost" onClick={() => save.mutate({ apiKey: null })}>Remove</Button>
              </div>
            ) : (
              <div className="flex min-w-0 gap-2">
                <Input type="password" autoComplete="off" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} className="min-w-0 flex-1" />
                <Button variant="primary" disabled={!key.trim()} loading={save.isPending} onClick={() => save.mutate({ apiKey: key.trim() })}>Save</Button>
              </div>
            )}
          </Field>
          <Field label="Model">
            <div className="flex min-w-0 gap-2">
              <Input value={model ?? s.model} onChange={(e) => setModel(e.target.value)} className="min-w-0 flex-1" />
              {model !== null && model !== s.model && <Button onClick={() => save.mutate({ model })}>Save</Button>}
            </div>
          </Field>
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" icon={Eye} loading={loadPreview.isPending} onClick={() => loadPreview.mutate()}>Preview what will be sent</Button>
        {s.enabled && (
          <Button size="sm" variant="primary" icon={Send} disabled={!canSend} loading={run.isPending} onClick={() => run.mutate()} title={!preview ? 'Preview the payload first' : undefined}>
            Send to Claude
          </Button>
        )}
      </div>
      {s.enabled && !s.hasKey && <p className="mt-2 text-[12px] text-fg-3">Add a key to enable sending.</p>}
      {s.enabled && s.hasKey && !preview && <p className="mt-2 text-[12px] text-fg-3">Preview the payload first; then you can send exactly that.</p>}
      {preview && (
        <div className="mt-3">
          <div className="mb-1.5 text-[13px] font-medium text-fg-2">Exactly this JSON goes to api.anthropic.com:</div>
          <pre className="max-h-72 overflow-y-auto rounded-xl border border-line bg-bg p-3 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap">{JSON.stringify(preview, null, 2)}</pre>
        </div>
      )}
      {answer && (
        <div className="mt-4 space-y-2 rounded-xl border border-line p-3">
          <div className="text-[12px] text-fg-3">Ideas from {answer.model}{answer.truncated ? ' (cut short)' : ''}</div>
          {answer.text
            .split(/\n\s*\n/)
            .map((p) => p.trim())
            .filter(Boolean)
            .map((p, i) => (
              <p key={i} className="text-[13.5px] leading-relaxed break-words whitespace-pre-line text-fg">{p}</p>
            ))}
        </div>
      )}
    </Card>
  );
}
