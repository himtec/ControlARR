import { describe, expect, it } from 'vitest';
import { NetworkAllowlist, inCidr, parseCidr, toBytes } from '../src/net';

describe('network allowlist', () => {
  const nets = new NetworkAllowlist(['192.168.1.0/24', '100.64.0.0/10', '127.0.0.1/32', '::1/128']);

  it('allows LAN, Tailscale and loopback', () => {
    expect(nets.allows('192.168.1.20')).toBe(true);
    expect(nets.allows('100.64.0.18')).toBe(true);
    expect(nets.allows('127.0.0.1')).toBe(true);
    expect(nets.allows('::1')).toBe(true);
  });

  it('handles IPv4-mapped IPv6 peers', () => {
    expect(nets.allows('::ffff:192.168.1.28')).toBe(true);
    expect(nets.allows('::ffff:8.8.8.8')).toBe(false);
  });

  it('blocks everything else', () => {
    expect(nets.allows('192.168.2.1')).toBe(false);
    expect(nets.allows('8.8.8.8')).toBe(false);
    expect(nets.allows('100.128.0.1')).toBe(false); // just past the shared range. private-check: allow
    expect(nets.allows(undefined)).toBe(false);
    expect(nets.allows('not-an-ip')).toBe(false);
  });

  it('parses IPv6 CIDRs', () => {
    expect(inCidr('fd7a:115c:a1e0::1', parseCidr('fd7a:115c:a1e0::/48'))).toBe(true);
    expect(inCidr('fd7a:115c:a1e1::1', parseCidr('fd7a:115c:a1e0::/48'))).toBe(false);
    expect(toBytes('::')).toEqual(new Uint8Array(16));
  });

  it('rejects invalid networks', () => {
    expect(() => parseCidr('192.168.0.0/33')).toThrow();
    expect(() => parseCidr('nope/8')).toThrow();
  });
});
