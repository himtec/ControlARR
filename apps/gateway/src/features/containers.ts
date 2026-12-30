/**
 * Container control: the switch in Settings, the helper on this machine, and pairing with a
 * helper on another machine. The Docker work itself is done by the helper process
 * (src/helper/helper.ts); this module only decides whether it may be asked at all.
 */
import fs from 'node:fs';
import { z } from 'zod';
import type { ContainerControl } from '@controlarr/shared';
import type { Store } from '../store';
import type { AuthService } from '../auth';
import { LOCAL_HELPER_URL, UpstreamError, describeFetchError } from '../upstream';
import { registerFeature } from './registry';

const KEY = 'containers.enabled';

/**
 * The saved switch. A settings file from before the switch existed has no value; if it
 * already holds a helper, container control was in use, so it counts as on.
 */
export function containerSwitch(store: Store): boolean {
  return store.kvGet<boolean | null>(KEY, null) ?? store.list('agent').length > 0;
}

/** Container control is usable only with the switch on and a working password login. */
export function containerControlOn(store: Store, auth: AuthService): boolean {
  return auth.protects() && containerSwitch(store);
}

export const CONTROL_OFF_REASON = 'Container control is off. Turn it on in Settings → Container control (the password login must be on).';

/** "192.168.1.20", "host:8456" or a full URL → "http://host:8456". */
export function helperAddress(input: string): string {
  let s = input.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  const u = new URL(s);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Use an http(s) address');
  if (!u.port && u.protocol === 'http:') u.port = '8456';
  return u.origin;
}

registerFeature(({ app, config, store, up, auth, monitor, overview }) => {
  const localAvailable = () => {
    try {
      return fs.statSync(config.helperSocket).isSocket();
    } catch {
      return false;
    }
  };

  const state = (): ContainerControl => ({
    enabled: containerSwitch(store),
    loginOk: auth.protects(),
    localAvailable: localAvailable(),
    helpers: store.list('agent').map((h) => ({ id: h.id, name: h.name, address: h.options?.local ? 'This machine' : h.baseUrl, local: h.options?.local === true })),
  });

  const needLogin = () => {
    if (!auth.protects()) throw Object.assign(new Error('Container control needs the password login. Turn the login on first.'), { statusCode: 403 });
  };

  const changed = () => {
    for (const h of store.list('agent')) monitor.forget(h.id);
    overview.invalidate();
  };

  app.get('/api/containers/settings', async () => state());

  app.put('/api/containers/settings', async (req) => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    if (enabled) {
      needLogin();
      // First time on a machine with its own helper: add it. No address or token is involved.
      if (localAvailable() && !store.list('agent').some((h) => h.options?.local))
        store.create({ type: 'agent', name: 'This machine', baseUrl: LOCAL_HELPER_URL, options: { local: true } });
    }
    store.kvSet(KEY, enabled);
    store.addEvent({ kind: 'info', severity: enabled ? 'warn' : 'info', title: `Container control turned ${enabled ? 'on' : 'off'}`, detail: `From ${req.socket.remoteAddress ?? 'unknown'}` });
    changed();
    return state();
  });

  /** Pair with a helper on another machine using its one-time code. */
  app.post('/api/containers/pair', async (req) => {
    needLogin();
    const body = z.object({ address: z.string().trim().min(3).max(200), code: z.string().trim().min(4).max(20), name: z.string().trim().max(60).optional() }).parse(req.body);
    let address: string;
    try {
      address = helperAddress(body.address);
    } catch {
      throw Object.assign(new Error("That doesn't look like an address. Example: 192.168.1.20"), { statusCode: 400 });
    }
    if (store.list('agent').some((h) => h.baseUrl === address)) throw Object.assign(new Error('This helper is already paired. Remove it first to pair again.'), { statusCode: 409 });
    let res: Response;
    try {
      res = await fetch(`${address}/v1/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: body.code, label: 'ControlARR server' }),
        signal: AbortSignal.timeout(10_000),
        redirect: 'manual',
      });
    } catch (err) {
      const e = describeFetchError(err);
      throw new UpstreamError(`Cannot reach a helper at ${address}: ${e.message}`, 502, 'Check the address, that the helper is running, and that port 8456 is open between the two machines.');
    }
    const data = (await res.json().catch(() => ({}))) as { token?: string; error?: string; version?: string };
    if (res.status === 404) throw new UpstreamError('Something answered at that address, but it is not a ControlARR helper that supports pairing.', 502);
    if (!res.ok || !data.token) throw new UpstreamError(data.error ?? `The helper refused (HTTP ${res.status})`, res.status >= 400 && res.status < 500 ? 400 : 502);
    const created = store.create({ type: 'agent', name: body.name || `Helper ${new URL(address).hostname}`, baseUrl: address, apiKey: data.token });
    store.kvSet(KEY, true);
    store.addEvent({ kind: 'info', severity: 'warn', title: `Paired with a helper at ${new URL(address).host}`, detail: `From ${req.socket.remoteAddress ?? 'unknown'}`, instanceId: created.id });
    changed();
    return { ok: true, helper: created, version: data.version };
  });
});
