import { loadConfig, APP_VERSION } from './config';
import { buildApp } from './app';
import { DEMO_SEEDS } from './features';

/** Fill an empty server with services that point at the mock (development and screenshots). */
function seedDemo(store: Awaited<ReturnType<typeof buildApp>>['store']) {
  const host = process.env.CONTROLARR_DEMO_HOST ?? '127.0.0.1';
  const q = store.create({ type: 'qbittorrent', name: 'qBittorrent', baseUrl: `http://${host}:18080`, username: 'admin', password: 'demo' });
  store.create({ type: 'sonarr', name: 'Sonarr', baseUrl: `http://${host}:18989`, apiKey: 'demo-sonarr' });
  store.create({ type: 'radarr', name: 'Radarr', baseUrl: `http://${host}:17878`, apiKey: 'demo-radarr' });
  store.create({ type: 'gluetun', name: 'Gluetun', baseUrl: `http://${host}:18000`, apiKey: 'demo-gluetun', options: { linkedQbitId: q.id } });
  store.create({ type: 'lidarr', name: 'Lidarr', baseUrl: `http://${host}:18686`, apiKey: 'demo-lidarr' });
  store.create({ type: 'prowlarr', name: 'Prowlarr', baseUrl: `http://${host}:19696`, apiKey: 'demo-prowlarr' });
  store.create({ type: 'plex', name: 'Plex', baseUrl: `http://${host}:13240`, apiKey: 'demo-plex' });
  store.create({ type: 'jellyfin', name: 'Jellyfin', baseUrl: `http://${host}:18096`, apiKey: 'demo-jellyfin' });
  store.create({ type: 'agent', name: 'Media host helper', baseUrl: `http://${host}:18456`, apiKey: 'demo-agent-token' });
  store.create({ type: 'proxmox', name: 'pve', baseUrl: `https://${host}:18006`, apiKey: 'root@pam!controlarr=demo-secret', options: { insecureTls: true, protectedVmids: [201] } });
  store.create({ type: 'tdarr', name: 'Tdarr', baseUrl: `http://${host}:18265` });
  store.create({ type: 'audiobookshelf', name: 'Audiobookshelf', baseUrl: `http://${host}:13379`, apiKey: 'demo-abs' });
  store.create({ type: 'immich', name: 'Immich', baseUrl: `http://${host}:12283`, apiKey: 'demo-immich' });
  store.create({ type: 'cloudflare', name: 'Cloudflare', baseUrl: `http://${host}:18443/client/v4`, apiKey: 'demo-cloudflare', options: { accountId: '0123456789abcdef0123456789abcdef' } });
  for (const seed of DEMO_SEEDS) seed(store, host);
}

export async function serve() {
  const config = loadConfig();
  const { app, store, auth, secretGenerated } = await buildApp({ config });

  if (secretGenerated) app.log.warn('Created a new encryption key in the data folder (secret.key). Back it up together with config.json: one is useless without the other.');

  if (config.seedDemo && store.list().length === 0) {
    seedDemo(store);
    app.log.info('Seeded demo services that point at the mock');
  }

  if (!auth.enabled()) app.log.warn('The password login is OFF. Anyone on the allowed networks can use ControlARR. Container control stays off.');
  else if (!auth.passwordSet()) app.log.warn('No password has been set yet, so nobody can sign in. Set one with: controlarr set-password');

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.port, host: config.host });
  app.log.info(`ControlARR ${APP_VERSION} listening on http://${config.host}:${config.port}`);
}
