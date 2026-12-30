/**
 * SearXNG search provider (`id: "searxng"`) for `ctx.web`.
 * Features:
 * - GET `{searxngUrl}/search?q=<encoded>&format=json` (+ optional language, categories, time_range)
 * - Caller AbortSignal propagation merged with default timeout (15,000ms)
 * - URL canonicalization & deduplication (strips tracking params and #fragment)
 * - Score-descending sort, snippet whitespace normalization & truncation (400 chars default)
 * - In-memory LRU cache (5 min TTL, max 200 entries; caches only non-empty successes)
 */

import { LruCache } from './cache.js';
import {
  createWebError,
  isValidHttpUrl,
  isWebError,
  type ResolvedConfig,
  type WebSearchProvider,
  type WebSearchRequest,
  type WebSearchResult,
  type WebSearchSource,
} from './config.js';

export const SEARXNG_PROVIDER_ID = 'searxng';

const TRACKING_PARAM_NAMES = new Set([
  'spm',
  'fbclid',
  'gclid',
  'dclid',
  'gbraid',
  'wbraid',
  'yclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'ref_src',
  'ref_url',
  '_hsenc',
  '_hsmi',
  'mkt_tok',
  'vd_source',
  'share_source',
  'share_medium',
  'from_spmid',
]);

function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith('utm_') || TRACKING_PARAM_NAMES.has(lower);
}

/**
 * Truncate text to at most `maxChars` UTF-16 code units without splitting surrogate pairs.
 */
function truncateClean(text: string, maxChars: number, ellipsis = '…'): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= ellipsis.length) return text.slice(0, maxChars);
  let cut = maxChars - ellipsis.length;
  const lastCode = text.charCodeAt(cut - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    cut -= 1;
  }
  return `${text.slice(0, cut)}${ellipsis}`;
}

export interface CanonicalUrl {
  readonly displayUrl: string;
  readonly dedupKey: string;
}

/**
 * Canonicalize a search result URL: require HTTP(S), strip `#fragment` and common tracking
 * query parameters, and produce a normalized deduplication key with sorted query params.
 */
export function canonicalizeSearchUrl(rawUrl: string): CanonicalUrl | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return undefined;
  }
  if (parsed.hostname.length === 0) {
    return undefined;
  }

  parsed.hash = '';

  const kept: [string, string][] = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    if (!isTrackingParam(key)) {
      kept.push([key, value]);
    }
  }

  const displayParams = new URLSearchParams();
  for (const [key, value] of kept) {
    displayParams.append(key, value);
  }
  parsed.search = displayParams.toString();
  const displayUrl = parsed.toString();

  const dedup = new URL(displayUrl);
  if (dedup.pathname.length > 1 && dedup.pathname.endsWith('/')) {
    dedup.pathname = dedup.pathname.replace(/\/+$/u, '') || '/';
  }
  const sorted = [...kept].sort((a, b) => {
    const keyCmp = a[0].localeCompare(b[0]);
    return keyCmp !== 0 ? keyCmp : a[1].localeCompare(b[1]);
  });
  const dedupParams = new URLSearchParams();
  for (const [key, value] of sorted) {
    dedupParams.append(key, value);
  }
  dedup.search = dedupParams.toString();

  return {
    displayUrl,
    dedupKey: dedup.toString(),
  };
}

/**
 * Collapse whitespace and truncate a search snippet to `maxChars` characters.
 */
export function cleanSnippet(raw: string, maxChars: number): string {
  const collapsed = raw.replace(/\s+/gu, ' ').trim();
  if (collapsed.length === 0) return '';
  return truncateClean(collapsed, maxChars);
}

function normalizePublishedAt(item: Record<string, unknown>): string | undefined {
  const candidate = item.publishedDate ?? item.pubdate ?? item.published_date;
  if (typeof candidate !== 'string') return undefined;
  const trimmed = candidate.trim();
  if (trimmed.length === 0) return undefined;
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString();
  }
  return trimmed;
}

/**
 * Filter, score-sort, deduplicate, and normalize raw SearXNG JSON results.
 */
export function parseSearxngResults(
  payload: unknown,
  maxSnippetChars: number,
): WebSearchSource[] {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw createWebError('SearXNG returned an invalid JSON payload', 'WEB_PROVIDER_ERROR');
  }

  const rawResults = (payload as Record<string, unknown>).results;
  if (!Array.isArray(rawResults)) {
    throw createWebError('SearXNG response is missing a "results" array', 'WEB_PROVIDER_ERROR');
  }

  interface RankedItem {
    readonly index: number;
    readonly score: number;
    readonly canonical: CanonicalUrl;
    readonly title: string | undefined;
    readonly snippet: string | undefined;
    readonly publishedAt: string | undefined;
  }

  const ranked: RankedItem[] = [];
  for (let i = 0; i < rawResults.length; i += 1) {
    const entry = rawResults[i];
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const canonical =
      typeof item.url === 'string' ? canonicalizeSearchUrl(item.url) : undefined;
    if (canonical === undefined) continue;

    const score =
      typeof item.score === 'number' && Number.isFinite(item.score)
        ? item.score
        : Number.NEGATIVE_INFINITY;
    const title =
      typeof item.title === 'string' && item.title.trim().length > 0
        ? item.title.replace(/\s+/gu, ' ').trim()
        : undefined;
    const rawSnippet =
      typeof item.content === 'string'
        ? item.content
        : typeof item.snippet === 'string'
          ? item.snippet
          : undefined;
    const cleaned = rawSnippet !== undefined ? cleanSnippet(rawSnippet, maxSnippetChars) : '';
    const publishedAt = normalizePublishedAt(item);

    ranked.push({
      index: i,
      score,
      canonical,
      title,
      snippet: cleaned.length > 0 ? cleaned : undefined,
      publishedAt,
    });
  }

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.index - b.index;
  });

  const seen = new Set<string>();
  const sources: WebSearchSource[] = [];
  for (const item of ranked) {
    if (seen.has(item.canonical.dedupKey)) continue;
    seen.add(item.canonical.dedupKey);
    sources.push({
      url: item.canonical.displayUrl,
      ...(item.title !== undefined ? { title: item.title } : {}),
      ...(item.snippet !== undefined ? { snippet: item.snippet } : {}),
      ...(item.publishedAt !== undefined ? { publishedAt: item.publishedAt } : {}),
    });
  }

  return sources;
}

function applyMaxResults(
  sources: readonly WebSearchSource[],
  maxResults: number | undefined,
): WebSearchResult {
  if (maxResults === undefined) {
    return { sources, truncated: false };
  }
  if (maxResults <= 0) {
    return { sources: [], truncated: sources.length > 0 };
  }
  if (sources.length <= maxResults) {
    return { sources, truncated: false };
  }
  return {
    sources: sources.slice(0, maxResults),
    truncated: true,
  };
}

export interface SearxngProviderDeps {
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

export class SearxngSearchProvider implements WebSearchProvider {
  readonly id = SEARXNG_PROVIDER_ID;
  readonly title = 'SearXNG';
  readonly description = {
    en: 'Local self-hosted SearXNG metasearch instance with URL deduplication and in-memory LRU cache.',
    zh: '本地自托管 SearXNG 元搜索服务，内置 URL 去重清洗与内存 LRU 缓存。',
  } as const;

  private readonly config: ResolvedConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly cache: LruCache<string, readonly WebSearchSource[]>;

  constructor(config: ResolvedConfig, deps: SearxngProviderDeps = {}) {
    this.config = config;
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch;
    this.cache = new LruCache<string, readonly WebSearchSource[]>(
      config.searchCacheMaxEntries,
      config.searchCacheTtlMs,
      deps.now,
    );
  }

  /** Local configuration check only — never makes network requests. */
  available(): boolean {
    return isValidHttpUrl(this.config.searxngUrl);
  }

  /** Local configuration check only — never makes network requests. */
  async ready(_llmProvider: string | undefined): Promise<boolean> {
    return this.available();
  }

  clearCache(): void {
    this.cache.clear();
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    if (signal?.aborted) {
      throw createWebError('SearXNG search aborted', 'WEB_ABORTED', { cause: signal.reason });
    }
    if (!this.available()) {
      throw createWebError(
        'SearXNG provider is unavailable: invalid or missing searxngUrl',
        'WEB_PROVIDER_CONFIGURED_UNAVAILABLE',
      );
    }

    const query = request.query.trim();
    if (query.length === 0) {
      return { sources: [], truncated: false };
    }

    const cacheKey = JSON.stringify([
      query.toLowerCase(),
      this.config.searxngLanguage ?? '',
      this.config.searxngCategories ?? '',
      this.config.searxngTimeRange ?? '',
    ]);

    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) {
      return applyMaxResults(cached, request.maxResults);
    }

    const searchUrl = new URL(`${this.config.searxngUrl}/search`);
    searchUrl.searchParams.set('q', query);
    searchUrl.searchParams.set('format', 'json');
    if (this.config.searxngLanguage !== undefined) {
      searchUrl.searchParams.set('language', this.config.searxngLanguage);
    }
    if (this.config.searxngCategories !== undefined) {
      searchUrl.searchParams.set('categories', this.config.searxngCategories);
    }
    if (this.config.searxngTimeRange !== undefined) {
      searchUrl.searchParams.set('time_range', this.config.searxngTimeRange);
    }

    const timeoutController = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      timeoutController.abort(new Error(`SearXNG request timed out after ${this.config.searchTimeoutMs}ms`));
    }, this.config.searchTimeoutMs);
    timer.unref?.();

    const mergedSignal =
      signal !== undefined
        ? AbortSignal.any([signal, timeoutController.signal])
        : timeoutController.signal;

    try {
      const response = await this.fetchImpl(searchUrl, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          'user-agent': this.config.userAgent,
        },
        signal: mergedSignal,
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw createWebError(
          `SearXNG returned HTTP ${response.status}`,
          'WEB_PROVIDER_ERROR',
        );
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch (error: unknown) {
        throw createWebError('SearXNG returned invalid JSON', 'WEB_PROVIDER_ERROR', {
          cause: error,
        });
      }

      const sources = parseSearxngResults(payload, this.config.maxSnippetChars);
      if (sources.length > 0) {
        this.cache.set(cacheKey, sources);
      }
      return applyMaxResults(sources, request.maxResults);
    } catch (error: unknown) {
      if (timedOut) {
        throw createWebError(
          `SearXNG search timed out after ${this.config.searchTimeoutMs}ms`,
          'WEB_FETCH_TIMEOUT',
        );
      }
      if (signal?.aborted) {
        throw createWebError('SearXNG search aborted', 'WEB_ABORTED', { cause: signal.reason });
      }
      if (isWebError(error)) {
        throw error;
      }
      const detail = error instanceof Error ? error.message : String(error);
      throw createWebError(`SearXNG search failed: ${detail}`, 'WEB_PROVIDER_ERROR', {
        cause: error,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
