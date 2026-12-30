import dns from 'node:dns';
import net from 'node:net';

/**
 * Outbound calls (Telegram, Cloudflare, Anthropic) must work on LANs that resolve IPv6 but
 * have no IPv6 route. Node's happy-eyeballs gives each address 250 ms, which abandons a
 * slow IPv4 host. Prefer IPv4 and allow 2.5 s per attempt.
 */
dns.setDefaultResultOrder('ipv4first');
if (net.getDefaultAutoSelectFamily()) net.setDefaultAutoSelectFamilyAttemptTimeout(2500);
