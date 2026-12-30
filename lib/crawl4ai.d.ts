/**
 * Crawl4AI fetch provider (`id: "crawl4ai"`) for `ctx.web`.
 * Features:
 * - Strict pre-flight SSRF protection (blocks non-HTTP(S), credentials, local/private/mapped IPs)
 * - In-memory FIFO semaphore (default maxConcurrency: 2) with AbortSignal cancellation
 * - Optional direct-fetch fast path for plain-text/Markdown/JSON URLs (SSRF & byte-capped)
 * - `POST {crawl4aiUrl}/md` with `Authorization: Bearer <token>`, `redirect: 'manual'`
 * - Automatic `fit` -> `raw` fallback when cleaned `fit` output is shorter than 200 chars
 * - Blank-line compression, safe truncation footer (default 24,000 chars), and LRU cache (10 min / 100 URLs)
 * - Complete Bearer token redaction from all errors and logs
 */
import { type DshLoggerLike, type ResolvedConfig, type WebFetchProvider, type WebFetchRequest, type WebFetchResult } from './config.js';
import { type DnsLookupFn } from './ssrf.js';
export declare const CRAWL4AI_PROVIDER_ID = "crawl4ai";
/**
 * Determine whether a URL path clearly points to a plain-text, Markdown, or structured-text
 * resource eligible for the lightweight direct-fetch fast path.
 */
export declare function isDirectTextUrl(url: URL): boolean;
export interface ExtractedCrawl4AiMarkdown {
    readonly markdown: string;
    readonly statusCode: number | undefined;
    readonly finalUrl: string | undefined;
}
/**
 * Extract Markdown content across Crawl4AI response shapes (`fit_markdown`, `raw_markdown`,
 * `markdown` string or object, `markdown_v2`, `result.markdown`, `content`, `text`, or raw string).
 */
export declare function extractCrawl4AiMarkdown(payload: unknown, mode: 'fit' | 'raw', secrets?: readonly (string | undefined)[]): ExtractedCrawl4AiMarkdown;
/**
 * Normalize line endings, trim trailing spaces per line, and compress 3+ consecutive newlines.
 */
export declare function cleanMarkdownText(raw: string): string;
/**
 * Clean blank lines and truncate long Markdown/text output while appending a clear footer.
 */
export declare function formatMarkdownOutput(raw: string, maxOutputChars: number): {
    content: string;
    truncated: boolean;
};
export interface Crawl4AiProviderDeps {
    readonly fetchImpl?: typeof fetch;
    readonly lookup?: DnsLookupFn;
    readonly now?: () => number;
    readonly logger?: DshLoggerLike;
}
export declare class Crawl4AiFetchProvider implements WebFetchProvider {
    readonly id = "crawl4ai";
    readonly title = "Crawl4AI";
    readonly description: {
        readonly en: 'Local self-hosted Crawl4AI Markdown extractor with SSRF protection, concurrency limit, fit->raw fallback, and LRU cache.';
        readonly zh: '本地自托管 Crawl4AI 网页抓取与 Markdown 提取服务，内置 SSRF 防护、并发限流、fit→raw 回退与内存 LRU 缓存。';
    };
    private readonly config;
    private readonly fetchImpl;
    private readonly lookup;
    private readonly logger;
    private readonly semaphore;
    private readonly cache;
    constructor(config: ResolvedConfig, deps?: Crawl4AiProviderDeps);
    /** Local configuration check only — never makes network requests. */
    available(): boolean;
    /** Local configuration check only — never makes network requests. */
    ready(_llmProvider: string | undefined): Promise<boolean>;
    clearCache(): void;
    private redact;
    private createError;
    private logWarn;
    fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult>;
    private tryDirectTextFetch;
    private readResponseBytesCapped;
    private fetchViaCrawl4Ai;
    private callCrawl4AiMd;
}
//# sourceMappingURL=crawl4ai.d.ts.map