/**
 * SearXNG search provider (`id: "searxng"`) for `ctx.web`.
 * Features:
 * - GET `{searxngUrl}/search?q=<encoded>&format=json` (+ optional language, categories, time_range)
 * - Caller AbortSignal propagation merged with default timeout (15,000ms)
 * - URL canonicalization & deduplication (strips tracking params and #fragment)
 * - Score-descending sort, snippet whitespace normalization & truncation (400 chars default)
 * - In-memory LRU cache (5 min TTL, max 200 entries; caches only non-empty successes)
 */
import { type ResolvedConfig, type WebSearchProvider, type WebSearchRequest, type WebSearchResult, type WebSearchSource } from './config.js';
export declare const SEARXNG_PROVIDER_ID = "searxng";
export interface CanonicalUrl {
    readonly displayUrl: string;
    readonly dedupKey: string;
}
/**
 * Canonicalize a search result URL: require HTTP(S), strip `#fragment` and common tracking
 * query parameters, and produce a normalized deduplication key with sorted query params.
 */
export declare function canonicalizeSearchUrl(rawUrl: string): CanonicalUrl | undefined;
/**
 * Collapse whitespace and truncate a search snippet to `maxChars` characters.
 */
export declare function cleanSnippet(raw: string, maxChars: number): string;
/**
 * Filter, score-sort, deduplicate, and normalize raw SearXNG JSON results.
 */
export declare function parseSearxngResults(payload: unknown, maxSnippetChars: number): WebSearchSource[];
export interface SearxngProviderDeps {
    readonly fetchImpl?: typeof fetch;
    readonly now?: () => number;
}
export declare class SearxngSearchProvider implements WebSearchProvider {
    readonly id = "searxng";
    readonly title = "SearXNG";
    readonly description: {
        readonly en: 'Local self-hosted SearXNG metasearch instance with URL deduplication and in-memory LRU cache.';
        readonly zh: '本地自托管 SearXNG 元搜索服务，内置 URL 去重清洗与内存 LRU 缓存。';
    };
    private readonly config;
    private readonly fetchImpl;
    private readonly cache;
    constructor(config: ResolvedConfig, deps?: SearxngProviderDeps);
    /** Local configuration check only — never makes network requests. */
    available(): boolean;
    /** Local configuration check only — never makes network requests. */
    ready(_llmProvider: string | undefined): Promise<boolean>;
    clearCache(): void;
    search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
}
//# sourceMappingURL=searxng.d.ts.map