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

import { LruCache } from './cache.js';
import {
  createWebError,
  isValidHttpUrl,
  isWebError,
  redactSecrets,
  type DshLoggerLike,
  type ResolvedConfig,
  type WebFetchProvider,
  type WebFetchRequest,
  type WebFetchResult,
} from './config.js';
import { Semaphore } from './semaphore.js';
import { assertSafeTargetUrl, type DnsLookupFn } from './ssrf.js';

export const CRAWL4AI_PROVIDER_ID = 'crawl4ai';

const MAX_DIRECT_REDIRECTS = 5;
const MAX_ERROR_SNIPPET_CHARS = 512;

const DIRECT_TEXT_FILENAMES = new Set([
  'robots.txt',
  'llms.txt',
  'llms-full.txt',
  'humans.txt',
  'security.txt',
]);

const DIRECT_TEXT_EXTENSIONS = [
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.xml',
  '.csv',
  '.tsv',
  '.toml',
  '.ini',
  '.log',
] as const;

/**
 * Determine whether a URL path clearly points to a plain-text, Markdown, or structured-text
 * resource eligible for the lightweight direct-fetch fast path.
 */
export function isDirectTextUrl(url: URL): boolean {
  const pathname = url.pathname.toLowerCase();
  const slashIndex = pathname.lastIndexOf('/');
  const filename = slashIndex === -1 ? pathname : pathname.slice(slashIndex + 1);
  if (filename.length === 0) return false;
  if (DIRECT_TEXT_FILENAMES.has(filename)) return true;
  return DIRECT_TEXT_EXTENSIONS.some((ext) => filename.endsWith(ext));
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function isHtmlContentType(contentType: string | null): boolean {
  const mime = (contentType ?? '').replace(/;.*$/s, '').trim().toLowerCase();
  return mime === 'text/html' || mime === 'application/xhtml+xml';
}

function isDecodableDirectContentType(contentType: string | null): boolean {
  if (contentType === null) return false;
  const mime = contentType.replace(/;.*$/s, '').trim().toLowerCase();
  if (isHtmlContentType(mime)) return false;
  if (mime.startsWith('text/')) return true;
  return (
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/yaml' ||
    mime === 'application/x-yaml' ||
    mime === 'application/toml' ||
    mime.endsWith('+json') ||
    mime.endsWith('+xml')
  );
}

function parseCharset(contentType: string | null): string {
  const match = /;\s*charset\s*=\s*"?([^";]+)"?/i.exec(contentType ?? '');
  return match?.[1]?.trim().toLowerCase() ?? 'utf-8';
}

function createTextDecoderSafe(charset: string): TextDecoder {
  try {
    return new TextDecoder(charset);
  } catch {
    return new TextDecoder('utf-8');
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function firstNonEmptyString(candidates: readonly unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) {
      return candidate;
    }
  }
  return undefined;
}

function extractValidStatusCode(root: Record<string, unknown>): number | undefined {
  const result = asRecord(root.result);
  const candidates = [root.status_code, root.statusCode, result?.status_code, result?.statusCode];
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599) {
      return value;
    }
  }
  return undefined;
}

function extractValidFinalUrl(root: Record<string, unknown>): string | undefined {
  const result = asRecord(root.result);
  const candidates = [
    root.redirected_url,
    root.final_url,
    result?.redirected_url,
    result?.final_url,
    result?.url,
    root.url,
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && isValidHttpUrl(value)) {
      return value;
    }
  }
  return undefined;
}

export interface ExtractedCrawl4AiMarkdown {
  readonly markdown: string;
  readonly statusCode: number | undefined;
  readonly finalUrl: string | undefined;
}

/**
 * Extract Markdown content across Crawl4AI response shapes (`fit_markdown`, `raw_markdown`,
 * `markdown` string or object, `markdown_v2`, `result.markdown`, `content`, `text`, or raw string).
 */
export function extractCrawl4AiMarkdown(
  payload: unknown,
  mode: 'fit' | 'raw',
  secrets: readonly (string | undefined)[] = [],
): ExtractedCrawl4AiMarkdown {
  if (typeof payload === 'string') {
    return { markdown: payload, statusCode: undefined, finalUrl: undefined };
  }

  const root = asRecord(payload);
  if (root === undefined) {
    throw createWebError('Crawl4AI returned an unexpected response payload', 'WEB_PROVIDER_ERROR');
  }

  if (root.success === false) {
    const errText =
      firstNonEmptyString([root.error, root.error_message, root.message]) ?? 'extraction failed';
    throw createWebError(
      `Crawl4AI failed: ${redactSecrets(errText, secrets)}`,
      'WEB_PROVIDER_ERROR',
    );
  }

  const result = asRecord(root.result);
  const mdObj = asRecord(root.markdown);
  const mdV2Obj = asRecord(root.markdown_v2);
  const resultMdObj = asRecord(result?.markdown);
  const resultMdV2Obj = asRecord(result?.markdown_v2);

  const fitCandidates: unknown[] = [
    root.fit_markdown,
    mdObj?.fit_markdown,
    mdV2Obj?.fit_markdown,
    resultMdObj?.fit_markdown,
    result?.fit_markdown,
    resultMdV2Obj?.fit_markdown,
  ];
  const rawCandidates: unknown[] = [
    root.raw_markdown,
    mdObj?.raw_markdown,
    mdV2Obj?.raw_markdown,
    resultMdObj?.raw_markdown,
    result?.raw_markdown,
    resultMdV2Obj?.raw_markdown,
  ];
  const sharedCandidates: unknown[] = [
    root.markdown,
    result?.markdown,
    mdObj?.markdown_with_citations,
    resultMdObj?.markdown_with_citations,
    root.content,
    root.text,
    result?.content,
    result?.text,
  ];

  const ordered =
    mode === 'fit'
      ? [...fitCandidates, ...sharedCandidates, ...rawCandidates]
      : [...rawCandidates, ...sharedCandidates, ...fitCandidates];

  const markdown = firstNonEmptyString(ordered) ?? '';
  return {
    markdown,
    statusCode: extractValidStatusCode(root),
    finalUrl: extractValidFinalUrl(root),
  };
}

/**
 * Normalize line endings, trim trailing spaces per line, and compress 3+ consecutive newlines.
 */
export function cleanMarkdownText(raw: string): string {
  return raw
    .replace(/\r\n?/gu, '\n')
    .replace(/[ \t]+$/gmu, '')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

function safePrefixSlice(text: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return text;
  let cut = maxLen;
  const lastCode = text.charCodeAt(cut - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    cut -= 1;
  }
  return text.slice(0, cut);
}

/**
 * Clean blank lines and truncate long Markdown/text output while appending a clear footer.
 */
export function formatMarkdownOutput(
  raw: string,
  maxOutputChars: number,
): { content: string; truncated: boolean } {
  const cleaned = cleanMarkdownText(raw);
  if (cleaned.length <= maxOutputChars) {
    return { content: cleaned, truncated: false };
  }

  const originalLength = cleaned.length;
  const buildFooter = (kept: number): string =>
    `\n\n[内容已截断：原始长度 ${originalLength} 字符，已保留前 ${kept} 字符（上限 ${maxOutputChars} 字符）]`;

  let kept = Math.max(0, maxOutputChars - buildFooter(maxOutputChars).length);
  for (let i = 0; i < 3; i += 1) {
    const sliced = safePrefixSlice(cleaned, kept);
    const footer = buildFooter(sliced.length);
    if (sliced.length + footer.length <= maxOutputChars) {
      return { content: `${sliced}${footer}`, truncated: true };
    }
    kept = Math.max(0, maxOutputChars - footer.length);
  }

  const fallback = safePrefixSlice(cleaned, kept);
  return { content: fallback, truncated: true };
}

export interface Crawl4AiProviderDeps {
  readonly fetchImpl?: typeof fetch;
  readonly lookup?: DnsLookupFn;
  readonly now?: () => number;
  readonly logger?: DshLoggerLike;
}

export class Crawl4AiFetchProvider implements WebFetchProvider {
  readonly id = CRAWL4AI_PROVIDER_ID;
  readonly title = 'Crawl4AI';
  readonly description = {
    en: 'Local self-hosted Crawl4AI Markdown extractor with SSRF protection, concurrency limit, fit->raw fallback, and LRU cache.',
    zh: '本地自托管 Crawl4AI 网页抓取与 Markdown 提取服务，内置 SSRF 防护、并发限流、fit→raw 回退与内存 LRU 缓存。',
  } as const;

  private readonly config: ResolvedConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly lookup: DnsLookupFn | undefined;
  private readonly logger: DshLoggerLike | undefined;
  private readonly semaphore: Semaphore;
  private readonly cache: LruCache<string, WebFetchResult>;

  constructor(config: ResolvedConfig, deps: Crawl4AiProviderDeps = {}) {
    this.config = config;
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch;
    this.lookup = deps.lookup;
    this.logger = deps.logger;
    this.semaphore = new Semaphore(config.maxFetchConcurrency);
    this.cache = new LruCache<string, WebFetchResult>(
      config.fetchCacheMaxEntries,
      config.fetchCacheTtlMs,
      deps.now,
    );
  }

  /** Local configuration check only — never makes network requests. */
  available(): boolean {
    return isValidHttpUrl(this.config.crawl4aiUrl) && Boolean(this.config.crawl4aiToken);
  }

  /** Local configuration check only — never makes network requests. */
  async ready(_llmProvider: string | undefined): Promise<boolean> {
    return this.available();
  }

  clearCache(): void {
    this.cache.clear();
  }

  private redact(text: string): string {
    return redactSecrets(text, [this.config.crawl4aiToken]);
  }

  private createError(message: string, code: string): Error {
    return createWebError(this.redact(message), code);
  }

  private logWarn(message: string): void {
    this.logger?.warn?.(this.redact(message));
  }

  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    if (signal?.aborted) {
      throw this.createError('Crawl4AI fetch aborted', 'WEB_ABORTED');
    }
    if (!this.available()) {
      throw this.createError(
        'Crawl4AI provider is unavailable: missing valid crawl4aiUrl or crawl4aiToken',
        'WEB_PROVIDER_CONFIGURED_UNAVAILABLE',
      );
    }

    // Strict pre-flight SSRF check before cache lookup or any outbound call.
    const { url: validatedUrl } = await assertSafeTargetUrl(request.url, {
      ...(this.lookup !== undefined ? { lookup: this.lookup } : {}),
      ...(signal !== undefined ? { signal } : {}),
    });

    const cacheKey = validatedUrl.toString();
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const timeoutController = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      timeoutController.abort(new Error(`fetch timed out after ${this.config.fetchTimeoutMs}ms`));
    }, this.config.fetchTimeoutMs);
    timer.unref?.();

    const mergedSignal =
      signal !== undefined
        ? AbortSignal.any([signal, timeoutController.signal])
        : timeoutController.signal;

    const isTimedOut = (): boolean => timedOut;

    try {
      if (this.config.directTextFastPath && isDirectTextUrl(validatedUrl)) {
        const direct = await this.tryDirectTextFetch(validatedUrl, mergedSignal, signal, isTimedOut);
        if (direct !== undefined) {
          if (direct.statusCode >= 200 && direct.statusCode < 300 && direct.body.content.length > 0) {
            this.cache.set(cacheKey, direct);
          }
          return direct;
        }
      }

      const result = await this.semaphore.run(
        async () => await this.fetchViaCrawl4Ai(validatedUrl, mergedSignal, signal, isTimedOut),
        mergedSignal,
      );

      if (result.statusCode >= 200 && result.statusCode < 300 && result.body.content.length > 0) {
        this.cache.set(cacheKey, result);
      }
      return result;
    } catch (error: unknown) {
      if (timedOut) {
        throw this.createError(
          `Crawl4AI fetch timed out after ${this.config.fetchTimeoutMs}ms`,
          'WEB_FETCH_TIMEOUT',
        );
      }
      if (signal?.aborted) {
        throw this.createError('Crawl4AI fetch aborted', 'WEB_ABORTED');
      }
      if (isWebError(error)) {
        throw this.createError(error.message, error.code);
      }
      const detail = error instanceof Error ? error.message : String(error);
      throw this.createError(`Crawl4AI fetch failed: ${detail}`, 'WEB_PROVIDER_ERROR');
    } finally {
      clearTimeout(timer);
    }
  }

  private async tryDirectTextFetch(
    initialUrl: URL,
    mergedSignal: AbortSignal,
    callerSignal: AbortSignal | undefined,
    isTimedOut: () => boolean,
  ): Promise<WebFetchResult | undefined> {
    let currentUrl = initialUrl;

    for (let redirects = 0; redirects <= MAX_DIRECT_REDIRECTS; redirects += 1) {
      let response: Response;
      try {
        response = await this.fetchImpl(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            accept: 'text/markdown, text/plain, application/json, application/xml, text/*;q=0.9',
            'user-agent': this.config.userAgent,
          },
          signal: mergedSignal,
        });
      } catch (error: unknown) {
        if (isTimedOut()) {
          throw this.createError(
            `direct text fetch timed out after ${this.config.fetchTimeoutMs}ms`,
            'WEB_FETCH_TIMEOUT',
          );
        }
        if (callerSignal?.aborted) {
          throw this.createError('direct text fetch aborted', 'WEB_ABORTED');
        }
        throw error;
      }

      if (isRedirectStatus(response.status)) {
        if (redirects >= MAX_DIRECT_REDIRECTS) {
          await response.body?.cancel().catch(() => {});
          throw this.createError(
            `exceeded maximum of ${MAX_DIRECT_REDIRECTS} redirects during direct text fetch`,
            'WEB_REDIRECT_BLOCKED',
          );
        }
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => {});
        if (location === null || location.trim().length === 0) {
          throw this.createError(
            `redirect response (HTTP ${response.status}) missing Location header`,
            'WEB_PROVIDER_ERROR',
          );
        }
        let target: URL;
        try {
          target = new URL(location, currentUrl);
        } catch {
          throw this.createError(`invalid redirect Location "${location}"`, 'WEB_INVALID_URL');
        }
        // Re-verify SSRF policy on every redirect hop.
        const checked = await assertSafeTargetUrl(target.toString(), {
          ...(this.lookup !== undefined ? { lookup: this.lookup } : {}),
          signal: mergedSignal,
        });
        currentUrl = checked.url;
        continue;
      }

      const contentType = response.headers.get('content-type');
      if (!isDecodableDirectContentType(contentType)) {
        await response.body?.cancel().catch(() => {});
        // Fall through to Crawl4AI for HTML or unknown content types.
        return undefined;
      }

      const { bytes, truncatedByBytes } = await this.readResponseBytesCapped(
        response,
        this.config.maxDirectBytes,
      );
      const decoder = createTextDecoderSafe(parseCharset(contentType));
      const decoded = decoder.decode(bytes, { stream: truncatedByBytes });
      const formatted = formatMarkdownOutput(decoded, this.config.maxOutputChars);
      return {
        url: currentUrl.toString(),
        statusCode: response.status,
        body: { kind: 'text', content: formatted.content },
        truncated: truncatedByBytes || formatted.truncated,
      };
    }

    return undefined;
  }

  private async readResponseBytesCapped(
    response: Response,
    maxBytes: number,
  ): Promise<{ bytes: Uint8Array; truncatedByBytes: boolean }> {
    if (response.body === null) {
      return { bytes: new Uint8Array(0), truncatedByBytes: false };
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    let truncatedByBytes = false;
    const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const remaining = maxBytes - total;
        if (value.byteLength > remaining) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
          truncatedByBytes = true;
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }

    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { bytes, truncatedByBytes };
  }

  private async fetchViaCrawl4Ai(
    targetUrl: URL,
    mergedSignal: AbortSignal,
    callerSignal: AbortSignal | undefined,
    isTimedOut: () => boolean,
  ): Promise<WebFetchResult> {
    const fitCandidate = await this.callCrawl4AiMd(
      targetUrl,
      'fit',
      mergedSignal,
      callerSignal,
      isTimedOut,
    );
    const cleanedFit = cleanMarkdownText(fitCandidate.markdown);
    let chosen = fitCandidate;

    if (cleanedFit.length < this.config.minFitMarkdownChars) {
      try {
        const rawCandidate = await this.callCrawl4AiMd(
          targetUrl,
          'raw',
          mergedSignal,
          callerSignal,
          isTimedOut,
        );
        const cleanedRaw = cleanMarkdownText(rawCandidate.markdown);
        if (cleanedRaw.length > cleanedFit.length) {
          chosen = rawCandidate;
        }
      } catch (error: unknown) {
        if (isTimedOut() || callerSignal?.aborted || cleanedFit.length === 0) {
          throw error;
        }
        const detail = error instanceof Error ? error.message : String(error);
        this.logWarn(`dsh-plugin-search: Crawl4AI raw fallback failed, keeping fit output: ${detail}`);
      }
    }

    const formatted = formatMarkdownOutput(chosen.markdown, this.config.maxOutputChars);
    return {
      url: chosen.finalUrl ?? targetUrl.toString(),
      statusCode: chosen.statusCode ?? 200,
      body: { kind: 'text', content: formatted.content },
      truncated: formatted.truncated,
    };
  }

  private async callCrawl4AiMd(
    targetUrl: URL,
    mode: 'fit' | 'raw',
    mergedSignal: AbortSignal,
    callerSignal: AbortSignal | undefined,
    isTimedOut: () => boolean,
  ): Promise<ExtractedCrawl4AiMarkdown> {
    const endpoint = `${this.config.crawl4aiUrl}/md`;
    const token = this.config.crawl4aiToken;
    if (!token) {
      throw this.createError('Crawl4AI bearer token is missing', 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE');
    }

    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        // Never follow redirects on credential-bearing requests so Bearer tokens cannot leak.
        redirect: 'manual',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/plain;q=0.9',
          'user-agent': this.config.userAgent,
        },
        body: JSON.stringify({ url: targetUrl.toString(), f: mode }),
        signal: mergedSignal,
      });
    } catch (error: unknown) {
      if (isTimedOut()) {
        throw this.createError(
          `Crawl4AI request (${mode}) timed out after ${this.config.fetchTimeoutMs}ms`,
          'WEB_FETCH_TIMEOUT',
        );
      }
      if (callerSignal?.aborted) {
        throw this.createError('Crawl4AI fetch aborted', 'WEB_ABORTED');
      }
      const detail = error instanceof Error ? error.message : String(error);
      throw this.createError(`Crawl4AI request (${mode}) failed: ${detail}`, 'WEB_PROVIDER_ERROR');
    }

    if (isRedirectStatus(response.status)) {
      await response.body?.cancel().catch(() => {});
      throw this.createError(
        `Crawl4AI endpoint returned HTTP ${response.status} redirect; credential-bearing redirects are blocked`,
        'WEB_REDIRECT_BLOCKED',
      );
    }

    if (!response.ok) {
      let snippet = '';
      try {
        const text = await response.text();
        snippet = text.replace(/\s+/gu, ' ').trim().slice(0, MAX_ERROR_SNIPPET_CHARS);
      } catch {
        // Ignore error-body read failures.
      }
      const suffix = snippet.length > 0 ? `: ${snippet}` : '';
      throw this.createError(
        `Crawl4AI returned HTTP ${response.status}${suffix}`,
        'WEB_PROVIDER_ERROR',
      );
    }

    const contentType = response.headers.get('content-type') ?? '';
    const rawText = await response.text();
    if (contentType.toLowerCase().includes('json')) {
      let payload: unknown;
      try {
        payload = JSON.parse(rawText);
      } catch {
        throw this.createError('Crawl4AI returned invalid JSON', 'WEB_PROVIDER_ERROR');
      }
      return extractCrawl4AiMarkdown(payload, mode, [token]);
    }

    // Some Crawl4AI deployments omit JSON Content-Type or return raw Markdown text directly.
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (parsed !== null && typeof parsed === 'object') {
        return extractCrawl4AiMarkdown(parsed, mode, [token]);
      }
    } catch {
      // Treat as raw Markdown string.
    }
    return { markdown: rawText, statusCode: response.status, finalUrl: undefined };
  }
}
