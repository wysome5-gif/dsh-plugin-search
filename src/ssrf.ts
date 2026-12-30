/**
 * Pre-flight SSRF protection: validates URL syntax, rejects embedded credentials and local
 * hostnames, resolves all A/AAAA records, and blocks loopback, private, link-local,
 * multicast, unspecified, CGNAT, documentation, and IPv4-mapped/translated IPv6 ranges.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import { createWebError } from './config.js';

export const MAX_TARGET_URL_LENGTH = 4096;

export interface ResolvedAddress {
  readonly address: string;
  readonly family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<readonly ResolvedAddress[]>;

export interface SsrfCheckOptions {
  readonly lookup?: DnsLookupFn;
  readonly signal?: AbortSignal;
}

export interface SsrfValidationResult {
  readonly url: URL;
  readonly hostname: string;
  readonly addresses: readonly ResolvedAddress[];
}

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.home.arpa',
] as const;

const defaultDnsLookup: DnsLookupFn = async (hostname: string) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results;
};

/**
 * Validate URL syntax: HTTP(S) only, bounded length, and no embedded credentials.
 */
export function validateUrlSyntax(rawUrl: string): URL {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw createWebError('URL must be a non-empty string', 'WEB_INVALID_URL');
  }
  if (rawUrl.length > MAX_TARGET_URL_LENGTH) {
    throw createWebError(
      `URL exceeds maximum allowed length of ${MAX_TARGET_URL_LENGTH}`,
      'WEB_INVALID_URL',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (error: unknown) {
    throw createWebError(`invalid URL: ${rawUrl}`, 'WEB_INVALID_URL', { cause: error });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw createWebError(
      `unsupported URL scheme "${parsed.protocol}" (only http and https are allowed)`,
      'WEB_INVALID_URL',
    );
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw createWebError('URLs with embedded credentials are not allowed', 'WEB_BLOCKED_URL');
  }
  return parsed;
}

/**
 * Return true if an IPv4 address string falls in a non-public / reserved range.
 * Fails closed (returns true) for malformed inputs.
 */
export function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return true;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) return true;
    const value = Number(part);
    if (value < 0 || value > 255) return true;
    octets.push(value);
  }

  const a = octets[0]!;
  const b = octets[1]!;
  const c = octets[2]!;

  if (a === 0) return true; // 0.0.0.0/8 (this network / unspecified)
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
  return false;
}

function parseIpv6Groups(raw: string): number[] | undefined {
  const withoutZone = raw.split('%', 1)[0] ?? '';
  if (withoutZone.length === 0) return undefined;

  let normalized = withoutZone;
  // Convert trailing dotted-quad IPv4 segment (e.g. ::ffff:127.0.0.1) to two hex groups.
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.indexOf('.', lastColon) !== -1) {
    const ipv4Part = normalized.slice(lastColon + 1);
    if (net.isIPv4(ipv4Part) !== true) return undefined;
    const octets = ipv4Part.split('.').map(Number);
    const high = ((octets[0]! << 8) | octets[1]!).toString(16);
    const low = ((octets[2]! << 8) | octets[3]!).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return undefined;

  const parseSide = (side: string): number[] | undefined => {
    if (side.length === 0) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-fA-F]{1,4}$/u.test(token)) return undefined;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const groups = parseSide(halves[0]!);
    return groups !== undefined && groups.length === 8 ? groups : undefined;
  }

  const left = parseSide(halves[0]!);
  const right = parseSide(halves[1]!);
  if (left === undefined || right === undefined) return undefined;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return undefined;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function groupsToIpv4(high: number, low: number): string {
  return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
}

/**
 * Return true if an IPv6 address string falls in a non-public / reserved range,
 * including IPv4-mapped (`::ffff:0:0/96`), SIIT (`::ffff:0:0:0/96`), NAT64 (`64:ff9b::/96`),
 * 6to4 (`2002::/16`), Teredo (`2001::/32`), ULA (`fc00::/7`), link-local (`fe80::/10`),
 * site-local (`fec0::/10`), multicast (`ff00::/8`), loopback (`::1`), and unspecified (`::`).
 * Fails closed (returns true) for malformed inputs.
 */
export function isBlockedIpv6(rawIp: string): boolean {
  const g = parseIpv6Groups(rawIp);
  if (g === undefined) return true;

  const g0 = g[0]!;
  const g1 = g[1]!;
  const g2 = g[2]!;
  const g3 = g[3]!;
  const g4 = g[4]!;
  const g5 = g[5]!;
  const g6 = g[6]!;
  const g7 = g[7]!;

  // ::/96 (includes ::/128 unspecified, ::1/128 loopback, and deprecated IPv4-compatible addresses)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isBlockedIpv4(groupsToIpv4(g6, g7));
  }

  // ::ffff:0:0:0/96 (IPv4-translated / SIIT)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return isBlockedIpv4(groupsToIpv4(g6, g7));
  }

  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isBlockedIpv4(groupsToIpv4(g6, g7));
  }

  // 64:ff9b:1::/48 (NAT64 local-use prefix)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) {
    return true;
  }

  // 100::/64 (discard-only)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) {
    return true;
  }

  // 2001::/32 (Teredo tunneling)
  if (g0 === 0x2001 && g1 === 0x0000) {
    return true;
  }

  // 2001:2::/48 (benchmarking)
  if (g0 === 0x2001 && g1 === 0x0002 && g2 === 0x0000) {
    return true;
  }

  // 2001:db8::/32 (documentation)
  if (g0 === 0x2001 && g1 === 0x0db8) {
    return true;
  }

  // 2002::/16 (6to4 — inspect embedded IPv4 address)
  if (g0 === 0x2002) {
    return isBlockedIpv4(groupsToIpv4(g1, g2));
  }

  // fc00::/7 (Unique Local Address)
  if ((g0 & 0xfe00) === 0xfc00) {
    return true;
  }

  // fe80::/10 (link-local)
  if ((g0 & 0xffc0) === 0xfe80) {
    return true;
  }

  // fec0::/10 (deprecated site-local)
  if ((g0 & 0xffc0) === 0xfec0) {
    return true;
  }

  // ff00::/8 (multicast)
  if ((g0 & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

/**
 * Check whether an IP literal (IPv4, IPv6, bracketed IPv6, or zoned IPv6) is blocked.
 * Fails closed (returns true) for invalid strings.
 */
export function isBlockedIp(rawIp: string): boolean {
  let clean = rawIp.trim();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  const zoneIndex = clean.indexOf('%');
  if (zoneIndex !== -1) {
    clean = clean.slice(0, zoneIndex);
  }
  const version = net.isIP(clean);
  if (version === 4) return isBlockedIpv4(clean);
  if (version === 6) return isBlockedIpv6(clean);
  return true;
}

function normalizeHostname(rawHostname: string): string {
  let host = rawHostname.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  while (host.endsWith('.')) {
    host = host.slice(0, -1);
  }
  return host;
}

function isBlockedHostname(hostname: string): boolean {
  if (hostname === 'localhost') return true;
  return BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
}

async function resolveWithAbort(
  lookup: DnsLookupFn,
  hostname: string,
  signal?: AbortSignal,
): Promise<readonly ResolvedAddress[]> {
  if (signal?.aborted) {
    throw createWebError('web fetch aborted', 'WEB_ABORTED', { cause: signal.reason });
  }
  if (!signal) {
    return await lookup(hostname);
  }

  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(createWebError('web fetch aborted', 'WEB_ABORTED', { cause: signal.reason }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

  try {
    return await Promise.race([lookup(hostname), abortPromise]);
  } finally {
    if (onAbort !== undefined) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

/**
 * Validate a target URL against SSRF rules before forwarding it to Crawl4AI or direct fetch.
 * Rejects non-HTTP(S) schemes, embedded credentials, local hostnames, and any URL whose
 * IP literal or any resolved DNS A/AAAA record falls in a blocked range.
 */
export async function assertSafeTargetUrl(
  rawUrl: string,
  options: SsrfCheckOptions = {},
): Promise<SsrfValidationResult> {
  const url = validateUrlSyntax(rawUrl);

  if (options.signal?.aborted) {
    throw createWebError('web fetch aborted', 'WEB_ABORTED', { cause: options.signal.reason });
  }

  const hostname = normalizeHostname(url.hostname);
  if (hostname.length === 0) {
    throw createWebError(`invalid URL hostname: ${rawUrl}`, 'WEB_INVALID_URL');
  }

  if (isBlockedHostname(hostname)) {
    throw createWebError(
      `blocked local or internal hostname "${hostname}"`,
      'WEB_BLOCKED_URL',
    );
  }

  const unzonedHost = hostname.split('%', 1)[0] ?? hostname;
  const literalVersion = net.isIP(unzonedHost);
  if (literalVersion !== 0) {
    if (isBlockedIp(hostname)) {
      throw createWebError(
        `blocked non-public IP address "${hostname}"`,
        'WEB_BLOCKED_URL',
      );
    }
    return {
      url,
      hostname,
      addresses: [{ address: unzonedHost, family: literalVersion }],
    };
  }

  const lookup = options.lookup ?? defaultDnsLookup;
  let addresses: readonly ResolvedAddress[];
  try {
    addresses = await resolveWithAbort(lookup, hostname, options.signal);
  } catch (error: unknown) {
    if (options.signal?.aborted) {
      throw createWebError('web fetch aborted', 'WEB_ABORTED', { cause: options.signal.reason });
    }
    if (error instanceof Error && error.name === 'WebError' && 'code' in error) {
      throw error;
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw createWebError(
      `DNS lookup failed for "${hostname}": ${detail}`,
      'WEB_FETCH_DNS_FAILED',
      { cause: error },
    );
  }

  if (addresses.length === 0) {
    throw createWebError(
      `DNS lookup returned no addresses for "${hostname}"`,
      'WEB_FETCH_DNS_FAILED',
    );
  }

  for (const record of addresses) {
    if (isBlockedIp(record.address)) {
      throw createWebError(
        `blocked target "${hostname}": resolved to non-public address "${record.address}"`,
        'WEB_BLOCKED_URL',
      );
    }
  }

  return { url, hostname, addresses };
}
