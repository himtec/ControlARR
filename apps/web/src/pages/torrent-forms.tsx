import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Magnet, Upload, X } from 'lucide-react';
import { addTorrents, useTransferControls } from '../lib/qbit';
import { errorText } from '../lib/api';
import { Sheet } from '../components/sheet';
import { Button, Field, Input, Select, Toggle } from '../components/ui';
import { toast } from '../components/toast';

export function AddTorrentSheet({ iid, open, onClose, categories }: { iid: string; open: boolean; onClose: () => void; categories: string[] }) {
  const qc = useQueryClient();
  const [urls, setUrls] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [category, setCategory] = useState('');
  const [savepath, setSavepath] = useState('');
  const [paused, setPaused] = useState(false);
  const [sequential, setSequential] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const add = useMutation({
    mutationFn: () => addTorrents(iid, { urls, files, category, savepath, paused, sequential }),
    onSuccess: () => {
      toast.ok(`Added ${files.length + urls.split('\n').filter((u) => u.trim()).length} torrent(s)`);
      qc.invalidateQueries({ queryKey: ['qbit', iid] });
      setUrls('');
      setFiles([]);
      onClose();
    },
    onError: (e) => toast.err(errorText(e)),
  });

  // Paste a magnet anywhere while the sheet is open.
  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text') ?? '';
      if (text.startsWith('magnet:') && !(e.target instanceof HTMLTextAreaElement)) setUrls((u) => (u ? `${u}\n${text}` : text));
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open]);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Add torrent"
      footer={
        <Button variant="primary" size="lg" className="w-full" loading={add.isPending} disabled={!urls.trim() && !files.length} onClick={() => add.mutate()}>
          Add to qBittorrent
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label="Magnet links or URLs" hint="One per line.">
          <div className="relative">
            <Magnet className="pointer-events-none absolute top-3 left-3 size-4 text-fg-3" aria-hidden />
            <textarea
              value={urls}
              onChange={(e) => setUrls(e.target.value)}
              rows={3}
              placeholder="magnet:?xt=urn:btih:…"
              className="w-full rounded-xl border border-line bg-raised py-2.5 pr-3 pl-9 font-mono text-[12.5px] outline-none focus:border-accent/60"
            />
          </div>
        </Field>
        <div>
          <input ref={fileInput} type="file" accept=".torrent,application/x-bittorrent" multiple hidden onChange={(e) => setFiles([...files, ...Array.from(e.target.files ?? [])])} />
          <Button icon={Upload} onClick={() => fileInput.current?.click()}>
            Choose .torrent files
          </Button>
          {files.length > 0 && (
            <ul className="mt-2 space-y-1">
              {files.map((f, i) => (
                <li key={i} className="flex items-center justify-between rounded-lg bg-raised px-3 py-1.5 font-mono text-[12px]">
                  <span className="truncate">{f.name}</span>
                  <button onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`} className="text-fg-3 hover:text-err">
                    <X className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Category">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">None</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Save path (optional)">
            <Input value={savepath} onChange={(e) => setSavepath(e.target.value)} placeholder="Default" />
          </Field>
        </div>
        <label className="flex items-center justify-between text-sm">
          <span className="font-medium">Add paused</span>
          <Toggle checked={paused} onChange={setPaused} label="Add paused" />
        </label>
        <label className="flex items-center justify-between text-sm">
          <span className="font-medium">Sequential download</span>
          <Toggle checked={sequential} onChange={setSequential} label="Sequential download" />
        </label>
      </div>
    </Sheet>
  );
}

const PRESETS = [0, 1, 2, 5, 10, 20, 50];

export function LimitsSheet({ iid, open, onClose, dl, up }: { iid: string; open: boolean; onClose: () => void; dl: number; up: number }) {
  const { setLimits } = useTransferControls(iid);
  const [d, setD] = useState(Math.round(dl / 1024 / 1024));
  const [u, setU] = useState(Math.round(up / 1024 / 1024));
  useEffect(() => {
    if (open) {
      setD(Math.round(dl / 1024 / 1024));
      setU(Math.round(up / 1024 / 1024));
    }
  }, [open, dl, up]);
  const row = (label: string, v: number, set: (n: number) => void) => (
    <Field label={`${label} limit (MB/s, 0 = unlimited)`}>
      <Input type="number" min={0} value={v} onChange={(e) => set(Math.max(0, Number(e.target.value)))} />
      <div className="mt-2 flex flex-wrap gap-1.5">
        {PRESETS.map((p) => (
          <button key={p} onClick={() => set(p)} className={`press rounded-lg border px-2.5 py-1 text-[12px] ${v === p ? 'border-accent bg-accent/15' : 'border-line bg-raised text-fg-2'}`}>
            {p === 0 ? '∞' : `${p} MB/s`}
          </button>
        ))}
      </div>
    </Field>
  );
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Global speed limits"
      size="sm"
      footer={
        <Button variant="primary" className="w-full" loading={setLimits.isPending} onClick={() => setLimits.mutate({ dl: d * 1024 * 1024, up: u * 1024 * 1024 }, { onSuccess: onClose })}>
          Apply
        </Button>
      }
    >
      <div className="space-y-5">
        {row('Download', d, setD)}
        {row('Upload', u, setU)}
        <p className="text-[12px] text-fg-3">The snail button toggles qBittorrent&apos;s alternative speed limits (set in qBittorrent).</p>
      </div>
    </Sheet>
  );
}
