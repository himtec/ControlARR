#!/usr/bin/env node
// Takes the pictures in docs/screenshots from a local server that is filled with the demo
// data of apps/mock. Nothing real is shown: the services, titles, addresses and names are made up.
//
//   pnpm build && node scripts/screenshots.mjs
//
// Needs Playwright with Chromium, which is not a dependency of this project:
//   npm install --no-save playwright && npx playwright install chromium
// (or point PLAYWRIGHT_MODULE at an installed copy of playwright's index.mjs).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'docs/screenshots');
const PORT = 18455;
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'demo-password';
const only = process.argv.slice(2);

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'controlarr-shots-'));
const children = [];
const start = (cmd, args, env) => {
  // Own process group, so that stopping also reaches what pnpm starts.
  const child = spawn(cmd, args, { cwd: root, env: { ...process.env, ...env }, stdio: 'ignore', detached: true });
  children.push(child);
  return child;
};
const stop = () => {
  for (const c of children) {
    try {
      process.kill(-c.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
  fs.rmSync(data, { recursive: true, force: true });
};
process.on('exit', stop);
process.on('SIGINT', () => process.exit(1));

async function waitFor(url, what) {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(url)).status < 500) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${what} did not start`);
}

start('pnpm', ['--filter', '@controlarr/mock', 'exec', 'tsx', 'src/main.ts'], {});
await waitFor('http://127.0.0.1:18989/api/v3/system/status', 'The mock');
start(process.execPath, [path.join(root, 'apps/gateway/dist/controlarr.mjs'), 'serve'], {
  CONTROLARR_PORT: String(PORT),
  CONTROLARR_HOST: '127.0.0.1',
  CONTROLARR_DATA: data,
  CONTROLARR_WEB_DIR: path.join(root, 'apps/web/dist'),
  CONTROLARR_SEED_DEMO: '1',
  CONTROLARR_INITIAL_PASSWORD: PASSWORD,
  TZ: 'UTC',
});
await waitFor(`${BASE}/api/health`, 'The server');

const browser = await chromium.launch();
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'dark', isMobile: true, hasTouch: true });
const page = await phone.newPage();
fs.mkdirSync(out, { recursive: true });

const settle = async (p, ms = 1200) => {
  await p.waitForLoadState('networkidle').catch(() => undefined);
  await p.waitForTimeout(ms);
};
const shot = async (p, name) => {
  if (only.length && !only.includes(name)) return;
  await p.screenshot({ path: path.join(out, `${name}.png`) });
  console.log(`  ${name}.png`);
};

// The sign-in page, then sign in.
await page.goto(BASE);
await settle(page, 600);
await shot(page, 'login');
await page.fill('input[type=password]', PASSWORD);
await page.click('button[type=submit]');
await page.waitForSelector('nav[aria-label=Main]');

const api = async (url, init) => {
  const r = await page.request.fetch(BASE + url, init);
  return r.json();
};
const W = { 'x-controlarr': '1', 'content-type': 'application/json' };
// Let the monitor see every demo service once, and switch container control on for its page.
await api('/api/containers/settings', { method: 'PUT', headers: W, data: { enabled: true } });
await page.waitForTimeout(6000);

const instances = await api('/api/instances');
const id = (type) => instances.find((i) => i.type === type)?.id;
const series = await api(`/api/i/${id('sonarr')}/api/v3/series`);

const pages = [
  ['home', '/'],
  ['library', `/library/${id('sonarr')}`],
  ['series', `/library/${id('sonarr')}/series/${series[0].id}`],
  ['downloads', `/downloads/${id('qbittorrent')}`],
  ['vpn', '/vpn'],
  ['queue', '/queue'],
  ['indexers', `/indexers/${id('prowlarr')}/indexers`],
  ['media', '/media'],
  ['requests', `/requests/${id('overseerr')}`],
  ['usenet', `/downloads/${id('sabnzbd')}`],
  ['pipeline', '/pipeline'],
  ['subtitles', `/subtitles/${id('bazarr')}`],
  ['books', `/library/${id('readarr')}`],
  ['homelab', '/homelab'],
  ['uptime', '/uptime'],
  ['portainer', '/portainer'],
  ['containers', '/containers'],
  ['advisor', '/advisor'],
];
for (const [name, url] of pages) {
  if (only.length && !only.includes(name)) continue;
  await page.goto(BASE + url);
  await settle(page);
  await shot(page, name);
}

// Settings: the sign-in and container-control sections.
if (!only.length || only.includes('settings-security')) {
  await page.goto(`${BASE}/settings`);
  await settle(page);
  await page.getByRole('heading', { name: 'Sign-in' }).evaluate((el) => {
    el.scrollIntoView({ block: 'start' });
    window.scrollBy(0, -80);
  });
  await page.waitForTimeout(300);
  await shot(page, 'settings-security');
}

// Search.
if (!only.length || only.includes('palette')) {
  await page.goto(BASE);
  await settle(page, 600);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('the');
  await page.waitForTimeout(900);
  await shot(page, 'palette');
}

// One wide picture for the desktop layout.
if (!only.length || only.includes('home-desktop')) {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark', storageState: await phone.storageState() });
  const wide = await desktop.newPage();
  await wide.goto(BASE);
  await settle(wide, 2500);
  await shot(wide, 'home-desktop');
}

await browser.close();
process.exit(0);
