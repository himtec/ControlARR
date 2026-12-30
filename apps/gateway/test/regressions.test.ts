import { describe, expect, it } from 'vitest';
import dns from 'node:dns';
import { absTokenKind, versionAtLeast } from '../src/services/test';

const jwt = (payload: object) => `xx.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;

describe('Audiobookshelf token kind', () => {
  it('tells API keys from legacy user tokens', () => {
    expect(absTokenKind(jwt({ keyId: 'k1', name: 'controlarr', type: 'api' }))).toBe('api');
    expect(absTokenKind(jwt({ userId: 'u1', username: 'root', iat: 1 }))).toBe('legacy');
    expect(absTokenKind(jwt({ userId: 'u1', type: 'access' }))).toBe('unknown');
    expect(absTokenKind('not-a-jwt')).toBe('unknown');
    expect(absTokenKind(undefined)).toBe('unknown');
  });
  it('compares versions', () => {
    expect(versionAtLeast('2.26.0', 2, 26)).toBe(true);
    expect(versionAtLeast('v2.38.1', 2, 26)).toBe(true);
    expect(versionAtLeast('2.25.9', 2, 26)).toBe(false);
    expect(versionAtLeast(undefined, 2, 26)).toBe(false);
  });
});

describe('network defaults', () => {
  it('prefers IPv4 for outbound calls', async () => {
    await import('../src/net-defaults');
    expect(dns.getDefaultResultOrder()).toBe('ipv4first');
  });
});
