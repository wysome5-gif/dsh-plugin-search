/**
 * Configuration, ambient DSH web-seam contracts, WebError host bridge, and secret redaction.
 *
 * Verified against local @deepseek-ai/dsh-web (0.4.0-rc.1) & @deepseek-ai/cordis (4.3.0):
 * - WebRuntime.registerSearchProvider(provider: WebSearchProvider): () => void
 * - WebRuntime.registerFetchProvider(provider: WebFetchProvider): () => void
 * - WebFetchBody is a closed union: { kind: 'html'; content: string } | { kind: 'text'; content: string }
 * - WebError extends HarnessError with (message: string, code: string, options?: ErrorOptions)
 * - Cordis validates `export const Config` via Standard Schema v1 (`~standard.validate`).
 */
/** Localized text shape from `@deepseek-ai/dsh-package-manifest`. */
export type LocalizedText = string | ({
    readonly en: string;
} & Partial<Record<string, string>>);
export interface WebSearchRequest {
    readonly query: string;
    readonly maxResults?: number;
    readonly llmProvider?: string;
}
export interface WebSearchSource {
    readonly url: string;
    readonly title?: string;
    readonly snippet?: string;
    readonly summary?: string;
    readonly publishedAt?: string;
}
export interface WebSearchResult {
    readonly content?: string;
    readonly sources: readonly WebSearchSource[];
    readonly truncated: boolean;
}
export interface WebSearchProvider {
    readonly id: string;
    readonly title?: string;
    readonly description?: LocalizedText;
    available(): boolean;
    ready?(llmProvider: string | undefined): Promise<boolean>;
    search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
}
export interface WebFetchRequest {
    readonly url: string;
}
/** Closed union owned by `@deepseek-ai/dsh-web` (no `'markdown'` arm; Markdown uses `'text'`). */
export type WebFetchBody = {
    readonly kind: 'html';
    readonly content: string;
} | {
    readonly kind: 'text';
    readonly content: string;
};
export interface WebFetchResult {
    readonly url: string;
    readonly statusCode: number;
    readonly body: WebFetchBody;
    readonly truncated: boolean;
}
export interface WebFetchProvider {
    readonly id: string;
    readonly title?: string;
    readonly description?: LocalizedText;
    available(): boolean;
    ready?(llmProvider: string | undefined): Promise<boolean>;
    fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult>;
}
export interface WebRuntimeLike {
    registerSearchProvider(provider: WebSearchProvider): () => void;
    registerFetchProvider(provider: WebFetchProvider): () => void;
}
export interface DshLoggerLike {
    info?(...args: unknown[]): void;
    warn?(...args: unknown[]): void;
    error?(...args: unknown[]): void;
    debug?(...args: unknown[]): void;
}
export interface DshContextLike {
    readonly web: WebRuntimeLike;
    readonly logger?: DshLoggerLike;
    effect?(fn: () => (() => void | Promise<void>) | void, label?: string): () => Promise<void>;
}
export interface WebErrorLike extends Error {
    readonly code: string;
}
export declare function createWebError(message: string, code: string, options?: ErrorOptions): WebErrorLike;
export declare function isWebError(error: unknown): error is WebErrorLike;
export declare const DEFAULT_SEARXNG_URL = "http://127.0.0.1:8080";
export declare const DEFAULT_CRAWL4AI_URL = "http://127.0.0.1:11235";
export declare const DEFAULT_SEARCH_TIMEOUT_MS = 15000;
export declare const DEFAULT_FETCH_TIMEOUT_MS = 30000;
export declare const DEFAULT_MAX_FETCH_CONCURRENCY = 2;
export declare const DEFAULT_MAX_OUTPUT_CHARS = 24000;
export declare const DEFAULT_MAX_SNIPPET_CHARS = 400;
export declare const DEFAULT_SEARCH_CACHE_TTL_SEC = 300;
export declare const DEFAULT_FETCH_CACHE_TTL_SEC = 600;
export declare const DEFAULT_SEARCH_CACHE_MAX_ENTRIES = 200;
export declare const DEFAULT_FETCH_CACHE_MAX_ENTRIES = 100;
export declare const DEFAULT_DIRECT_TEXT_FAST_PATH = true;
export declare const DEFAULT_MAX_DIRECT_BYTES = 2000000;
export declare const DEFAULT_MIN_FIT_MARKDOWN_CHARS = 200;
export declare const DEFAULT_USER_AGENT = "dsh-plugin-search/0.1.0 (+https://github.com/deepseek-ai/deepseek-harness)";
export declare const MAX_NODE_TIMER_DELAY_MS = 2147483647;
export interface PluginConfig {
    searxngUrl?: string;
    crawl4aiUrl?: string;
    crawl4aiToken?: string;
    crawl4aiTokenFile?: string;
    searxngLanguage?: string;
    searxngCategories?: string;
    searxngTimeRange?: string;
    searchTimeoutMs?: number;
    fetchTimeoutMs?: number;
    maxFetchConcurrency?: number;
    maxOutputChars?: number;
    maxSnippetChars?: number;
    cacheTtlSec?: number;
    fetchCacheTtlSec?: number;
    searchCacheMaxEntries?: number;
    fetchCacheMaxEntries?: number;
    directTextFastPath?: boolean;
    maxDirectBytes?: number;
    minFitMarkdownChars?: number;
    userAgent?: string;
}
export interface ResolvedConfig {
    readonly searxngUrl: string;
    readonly crawl4aiUrl: string;
    readonly crawl4aiToken: string | undefined;
    readonly tokenFileWarning: string | undefined;
    readonly searxngLanguage: string | undefined;
    readonly searxngCategories: string | undefined;
    readonly searxngTimeRange: string | undefined;
    readonly searchTimeoutMs: number;
    readonly fetchTimeoutMs: number;
    readonly maxFetchConcurrency: number;
    readonly maxOutputChars: number;
    readonly maxSnippetChars: number;
    readonly cacheTtlSec: number;
    readonly fetchCacheTtlSec: number;
    readonly searchCacheTtlMs: number;
    readonly fetchCacheTtlMs: number;
    readonly searchCacheMaxEntries: number;
    readonly fetchCacheMaxEntries: number;
    readonly directTextFastPath: boolean;
    readonly maxDirectBytes: number;
    readonly minFitMarkdownChars: number;
    readonly userAgent: string;
}
export interface StandardSchemaIssue {
    readonly message: string;
    readonly path?: readonly (PropertyKey | {
        readonly key: PropertyKey;
    })[];
}
export type StandardSchemaResult<Output> = {
    readonly value: Output;
    readonly issues?: undefined;
} | {
    readonly issues: readonly StandardSchemaIssue[];
};
export interface StandardSchemaV1<Input = unknown, Output = Input> {
    readonly '~standard': {
        readonly version: 1;
        readonly vendor: string;
        validate(value: unknown): StandardSchemaResult<Output>;
    };
}
/** Check whether a configured base URL is a valid HTTP(S) URL without embedded credentials. */
export declare function isValidHttpUrl(value: string | undefined): boolean;
/** Expand a leading `~` or `~/` to the current user's home directory. */
export declare function expandHomePath(inputPath: string): string;
/**
 * Redact known secret values (raw and URL-encoded) plus Bearer token patterns from logs/errors.
 */
export declare function redactSecrets(text: string, secrets?: readonly (string | undefined)[]): string;
/**
 * Pure zero-dependency Standard Schema v1 validator consumed by Cordis (`Config['~standard']`).
 */
export declare const Config: StandardSchemaV1<unknown, PluginConfig>;
/**
 * Resolve plugin configuration with environment-variable defaults and token-file loading.
 */
export declare function resolveConfig(raw?: Partial<PluginConfig>, env?: NodeJS.ProcessEnv): ResolvedConfig;
//# sourceMappingURL=config.d.ts.map