import { isIP } from 'node:net';

interface Cidr {
  bytes: Uint8Array;
  prefix: number;
}

function ipv4Bytes(ip: string): Uint8Array {
  return Uint8Array.from(ip.split('.').map((p) => Number(p)));
}

function ipv6Bytes(ip: string): Uint8Array {
  let s = ip;
  // Embedded IPv4 tail, e.g. ::ffff:192.168.1.5
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  let tail: number[] = [];
  if (v4) {
    tail = Array.from(ipv4Bytes(v4[1]));
    s = s.slice(0, -v4[1].length) + '0:0';
  }
  const [head, rest] = s.split('::');
  const h = head ? head.split(':') : [];
  const r = rest !== undefined && rest !== '' ? rest.split(':') : [];
  const missing = 8 - h.length - r.length;
  const groups = [...h, ...Array(rest !== undefined ? missing : 0).fill('0'), ...r];
  const out = new Uint8Array(16);
  groups.forEach((g, i) => {
    const n = parseInt(g || '0', 16);
    out[i * 2] = n >> 8;
    out[i * 2 + 1] = n & 0xff;
  });
  if (tail.length) out.set(tail, 12);
  return out;
}

/** Normalise an address to bytes; IPv4-mapped IPv6 becomes plain IPv4. */
export function toBytes(ip: string): Uint8Array | null {
  const clean = ip.replace(/^\[|\]$/g, '').split('%')[0];
  const kind = isIP(clean);
  if (kind === 4) return ipv4Bytes(clean);
  if (kind === 6) {
    const b = ipv6Bytes(clean);
    const mapped = b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff;
    return mapped ? b.slice(12) : b;
  }
  return null;
}

export function parseCidr(cidr: string): Cidr {
  const [addr, len] = cidr.split('/');
  const bytes = toBytes(addr);
  if (!bytes) throw new Error(`Invalid network: ${cidr}`);
  const max = bytes.length * 8;
  const prefix = len === undefined ? max : Number(len);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) throw new Error(`Invalid prefix: ${cidr}`);
  return { bytes, prefix };
}

export function inCidr(ip: string, net: Cidr): boolean {
  const b = toBytes(ip);
  if (!b || b.length !== net.bytes.length) return false;
  let bits = net.prefix;
  for (let i = 0; i < b.length && bits > 0; i++) {
    const take = Math.min(8, bits);
    const mask = (0xff << (8 - take)) & 0xff;
    if ((b[i] & mask) !== (net.bytes[i] & mask)) return false;
    bits -= take;
  }
  return true;
}

export class NetworkAllowlist {
  private nets: Cidr[];
  constructor(cidrs: string[]) {
    this.nets = cidrs.map(parseCidr);
  }
  allows(ip: string | undefined): boolean {
    if (!ip) return false;
    return this.nets.some((n) => inCidr(ip, n));
  }
}

export function isIpLiteral(host: string): boolean {
  return isIP(host.replace(/^\[|\]$/g, '')) !== 0;
}
