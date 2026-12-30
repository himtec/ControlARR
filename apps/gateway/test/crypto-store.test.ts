import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SecretBox, resolveSecret } from '../src/crypto';
import { Store, normaliseBaseUrl } from '../src/store';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'controlarr-'));

describe('SecretBox', () => {
  it('round-trips and uses a fresh IV each time', () => {
    const box = new SecretBox('s3cret');
    const a = box.encrypt('api-key-123');
    const b = box.encrypt('api-key-123');
    expect(a).not.toBe(b);
    expect(box.decrypt(a)).toBe('api-key-123');
  });

  it('fails with the wrong key (authenticated encryption)', () => {
    const enc = new SecretBox('one').encrypt('x');
    expect(() => new SecretBox('two').decrypt(enc)).toThrow();
  });

  it('generates and reuses a secret file when no env secret is given', () => {
    const dir = tmp();
    const first = resolveSecret(dir);
    const second = resolveSecret(dir);
    expect(first.generated).toBe(true);
    expect(second.generated).toBe(false);
    expect(second.secret).toBe(first.secret);
  });
});

describe('Store', () => {
  it('never writes secrets in plain text and never returns them publicly', () => {
    const dir = tmp();
    const store = new Store(dir, new SecretBox('k'));
    const created = store.create({ type: 'sonarr', name: 'Sonarr', baseUrl: '192.168.1.20:8989/', apiKey: 'PLAINKEY' });
    expect(created).not.toHaveProperty('apiKey');
    expect(created.hasApiKey).toBe(true);
    expect(created.baseUrl).toBe('http://192.168.1.20:8989');
    expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).not.toContain('PLAINKEY');
    expect(JSON.stringify(store.listPublic())).not.toContain('PLAINKEY');
    expect(store.get(created.id)?.apiKey).toBe('PLAINKEY');
  });

  it('keeps secrets on update unless replaced or cleared', () => {
    const store = new Store(tmp(), new SecretBox('k'));
    const { id } = store.create({ type: 'qbittorrent', name: 'q', baseUrl: 'http://x:8080', username: 'admin', password: 'pw' });
    store.update(id, { type: 'qbittorrent', name: 'q2', baseUrl: 'http://x:8080' });
    expect(store.get(id)?.password).toBe('pw');
    store.update(id, { type: 'qbittorrent', name: 'q2', baseUrl: 'http://x:8080', password: null });
    expect(store.get(id)?.password).toBeUndefined();
  });

  it('normalises base URLs', () => {
    expect(normaliseBaseUrl('http://10.0.0.5:8989/sonarr/')).toBe('http://10.0.0.5:8989/sonarr');
    expect(() => normaliseBaseUrl('ftp://x')).toThrow();
  });
});
