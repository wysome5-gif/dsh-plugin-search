/**
 * Pre-flight SSRF protection: validates URL syntax, rejects embedded credentials and local
 * hostnames, resolves all A/AAAA records, and blocks loopback, private, link-local,
 * multicast, unspecified, CGNAT, documentation, and IPv4-mapped/translated IPv6 ranges.
 */
export declare const MAX_TARGET_URL_LENGTH = 4096;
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
/**
 * Validate URL syntax: HTTP(S) only, bounded length, and no embedded credentials.
 */
export declare function validateUrlSyntax(rawUrl: string): URL;
/**
 * Return true if an IPv4 address string falls in a non-public / reserved range.
 * Fails closed (returns true) for malformed inputs.
 */
export declare function isBlockedIpv4(ip: string): boolean;
/**
 * Return true if an IPv6 address string falls in a non-public / reserved range,
 * including IPv4-mapped (`::ffff:0:0/96`), SIIT (`::ffff:0:0:0/96`), NAT64 (`64:ff9b::/96`),
 * 6to4 (`2002::/16`), Teredo (`2001::/32`), ULA (`fc00::/7`), link-local (`fe80::/10`),
 * site-local (`fec0::/10`), multicast (`ff00::/8`), loopback (`::1`), and unspecified (`::`).
 * Fails closed (returns true) for malformed inputs.
 */
export declare function isBlockedIpv6(rawIp: string): boolean;
/**
 * Check whether an IP literal (IPv4, IPv6, bracketed IPv6, or zoned IPv6) is blocked.
 * Fails closed (returns true) for invalid strings.
 */
export declare function isBlockedIp(rawIp: string): boolean;
/**
 * Validate a target URL against SSRF rules before forwarding it to Crawl4AI or direct fetch.
 * Rejects non-HTTP(S) schemes, embedded credentials, local hostnames, and any URL whose
 * IP literal or any resolved DNS A/AAAA record falls in a blocked range.
 */
export declare function assertSafeTargetUrl(rawUrl: string, options?: SsrfCheckOptions): Promise<SsrfValidationResult>;
//# sourceMappingURL=ssrf.d.ts.map