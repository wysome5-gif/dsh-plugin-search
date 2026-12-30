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

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Localized text shape from `@deepseek-ai/dsh-package-manifest`. */
export type LocalizedText = string | ({ readonly en: string } & Partial<Record<string, string>>);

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
export type WebFetchBody =
  | { readonly kind: 'html'; readonly content: string }
  | { readonly kind: 'text'; readonly content: string };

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

type WebErrorConstructor = new (
  message: string,
  code: string,
  options?: ErrorOptions,
) => WebErrorLike;

/** Standalone fallback matching `@deepseek-ai/dsh-web`'s `WebError` contract. */
class FallbackWebError extends Error implements WebErrorLike {
  readonly code: string;

  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
    this.name = 'WebError';
  }
}

/**
 * Dynamically resolve the host's `WebError` class when running inside DSH so thrown errors
 * preserve `instanceof HarnessError` identity for `dsh-tools` metadata extraction.
 * Uses a string variable specifier so zero runtime dependencies are required standalone.
 */
const DSH_WEB_SPECIFIER: string = '@deepseek-ai/dsh-web';
let webErrorCtor: WebErrorConstructor = FallbackWebError;
try {
  const mod = (await import(DSH_WEB_SPECIFIER)) as { WebError?: unknown };
  if (typeof mod.WebError === 'function') {
    webErrorCtor = mod.WebError as WebErrorConstructor;
  }
} catch {
  // Running standalone outside DSH (e.g. unit tests with node:test).
}

export function createWebError(
  message: string,
  code: string,
  options?: ErrorOptions,
): WebErrorLike {
  return new webErrorCtor(message, code, options);
}

export function isWebError(error: unknown): error is WebErrorLike {
  if (!(error instanceof Error)) return false;
  if (error instanceof webErrorCtor || error instanceof FallbackWebError) return true;
  return (
    error.name === 'WebError' &&
    'code' in error &&
    typeof (error as { code: unknown }).code === 'string'
  );
}

export const DEFAULT_SEARXNG_URL = 'http://127.0.0.1:8080';
export const DEFAULT_CRAWL4AI_URL = 'http://127.0.0.1:11235';
export const DEFAULT_SEARCH_TIMEOUT_MS = 15_000;
export const DEFAULT_FETCH_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_FETCH_CONCURRENCY = 2;
export const DEFAULT_MAX_OUTPUT_CHARS = 24_000;
export const DEFAULT_MAX_SNIPPET_CHARS = 400;
export const DEFAULT_SEARCH_CACHE_TTL_SEC = 300;
export const DEFAULT_FETCH_CACHE_TTL_SEC = 600;
export const DEFAULT_SEARCH_CACHE_MAX_ENTRIES = 200;
export const DEFAULT_FETCH_CACHE_MAX_ENTRIES = 100;
export const DEFAULT_DIRECT_TEXT_FAST_PATH = true;
export const DEFAULT_MAX_DIRECT_BYTES = 2_000_000;
export const DEFAULT_MIN_FIT_MARKDOWN_CHARS = 200;
export const DEFAULT_USER_AGENT =
  'dsh-plugin-search/0.1.0 (+https://github.com/deepseek-ai/deepseek-harness)';
export const MAX_NODE_TIMER_DELAY_MS = 2_147_483_647;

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
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[];
}

export type StandardSchemaResult<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: readonly StandardSchemaIssue[] };

export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    validate(value: unknown): StandardSchemaResult<Output>;
  };
}

function nonEmptyTrimmed(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/u, '');
}

/** Check whether a configured base URL is a valid HTTP(S) URL without embedded credentials. */
export function isValidHttpUrl(value: string | undefined): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.hostname.length === 0) return false;
  if (parsed.username.length > 0 || parsed.password.length > 0) return false;
  return true;
}

/** Expand a leading `~` or `~/` to the current user's home directory. */
export function expandHomePath(inputPath: string): string {
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

function isExplicitFilePath(candidate: string): boolean {
  return (
    candidate === '~' ||
    candidate.startsWith('~/') ||
    candidate.startsWith('~\\') ||
    candidate.startsWith('./') ||
    candidate.startsWith('../') ||
    candidate.startsWith('.\\') ||
    candidate.startsWith('..\\') ||
    candidate.startsWith('file://') ||
    path.isAbsolute(candidate)
  );
}

function isLikelyTokenFileExtension(candidate: string): boolean {
  if (!/\.(?:token|txt)$/i.test(candidate)) return false;
  if (/\s/.test(candidate)) return false;
  try {
    return fs.statSync(expandHomePath(candidate)).isFile();
  } catch {
    return false;
  }
}

function toFilesystemPath(rawPath: string): string {
  if (rawPath.startsWith('file://')) {
    return fileURLToPath(rawPath);
  }
  return path.resolve(expandHomePath(rawPath));
}

function readTokenFromFile(rawPath: string): {
  token: string | undefined;
  warning: string | undefined;
} {
  let filePath: string;
  try {
    filePath = toFilesystemPath(rawPath);
  } catch {
    return {
      token: undefined,
      warning: `dsh-plugin-search: invalid crawl4ai token file path "${rawPath}"`,
    };
  }

  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (error: unknown) {
    const code =
      error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'READ_ERROR';
    return {
      token: undefined,
      warning: `dsh-plugin-search: failed to read crawl4ai token file "${rawPath}" (${code})`,
    };
  }

  const lines = content.replace(/^\uFEFF/u, '').split(/\r?\n/u);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    return { token: trimmed, warning: undefined };
  }

  return {
    token: undefined,
    warning: `dsh-plugin-search: crawl4ai token file "${rawPath}" is empty`,
  };
}

function resolveToken(
  raw: Partial<PluginConfig>,
  env: NodeJS.ProcessEnv,
): { token: string | undefined; warning: string | undefined } {
  const explicitToken = nonEmptyTrimmed(raw.crawl4aiToken);
  if (explicitToken !== undefined) {
    if (isExplicitFilePath(explicitToken) || isLikelyTokenFileExtension(explicitToken)) {
      return readTokenFromFile(explicitToken);
    }
    return { token: explicitToken, warning: undefined };
  }

  const explicitTokenFile = nonEmptyTrimmed(raw.crawl4aiTokenFile);
  if (explicitTokenFile !== undefined) {
    return readTokenFromFile(explicitTokenFile);
  }

  const envToken = nonEmptyTrimmed(env.CRAWL4AI_API_TOKEN);
  if (envToken !== undefined) {
    if (isExplicitFilePath(envToken) || isLikelyTokenFileExtension(envToken)) {
      return readTokenFromFile(envToken);
    }
    return { token: envToken, warning: undefined };
  }

  const envTokenFile = nonEmptyTrimmed(env.CRAWL4AI_API_TOKEN_FILE);
  if (envTokenFile !== undefined) {
    return readTokenFromFile(envTokenFile);
  }

  return { token: undefined, warning: undefined };
}

/**
 * Redact known secret values (raw and URL-encoded) plus Bearer token patterns from logs/errors.
 */
export function redactSecrets(
  text: string,
  secrets: readonly (string | undefined)[] = [],
): string {
  let output = text;

  const variants = new Set<string>();
  for (const secret of secrets) {
    if (typeof secret !== 'string') continue;
    const trimmed = secret.trim();
    if (trimmed.length === 0) continue;
    variants.add(trimmed);
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) variants.add(encoded);
  }

  // Replace longest matches first so a shorter prefix cannot leave a tail behind.
  const ordered = [...variants].sort((a, b) => b.length - a.length);
  for (const variant of ordered) {
    output = output.replaceAll(variant, '[REDACTED]');
  }

  output = output.replace(/(authorization\s*[:=]\s*bearer\s+)[^\s"',;]+/giu, '$1[REDACTED]');
  output = output.replace(/\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/giu, '$1[REDACTED]');
  return output;
}

function validateOptionalString(
  obj: Record<string, unknown>,
  key: string,
  issues: StandardSchemaIssue[],
): string | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    issues.push({ message: `${key} must be a string`, path: [key] });
    return undefined;
  }
  return value;
}

function validateOptionalUrl(
  obj: Record<string, unknown>,
  key: string,
  issues: StandardSchemaIssue[],
): string | undefined {
  const value = validateOptionalString(obj, key, issues);
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed.length > 0 && !isValidHttpUrl(trimmed)) {
    issues.push({
      message: `${key} must be a valid http:// or https:// URL without embedded credentials`,
      path: [key],
    });
    return undefined;
  }
  return trimmed;
}

function validateOptionalInt(
  obj: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  issues: StandardSchemaIssue[],
): number | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    const range = max === Number.MAX_SAFE_INTEGER ? `>= ${min}` : `between ${min} and ${max}`;
    issues.push({ message: `${key} must be an integer ${range}`, path: [key] });
    return undefined;
  }
  return value;
}

function validateOptionalBoolean(
  obj: Record<string, unknown>,
  key: string,
  issues: StandardSchemaIssue[],
): boolean | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    issues.push({ message: `${key} must be a boolean`, path: [key] });
    return undefined;
  }
  return value;
}

/**
 * Pure zero-dependency Standard Schema v1 validator consumed by Cordis (`Config['~standard']`).
 */
export const Config: StandardSchemaV1<unknown, PluginConfig> = {
  '~standard': {
    version: 1,
    vendor: 'dsh-plugin-search',
    validate(raw: unknown): StandardSchemaResult<PluginConfig> {
      if (raw === undefined || raw === null) {
        return { value: {} };
      }
      if (typeof raw !== 'object' || Array.isArray(raw)) {
        return { issues: [{ message: 'config must be an object' }] };
      }

      const obj = raw as Record<string, unknown>;
      const issues: StandardSchemaIssue[] = [];

      const searxngUrl = validateOptionalUrl(obj, 'searxngUrl', issues);
      const crawl4aiUrl = validateOptionalUrl(obj, 'crawl4aiUrl', issues);
      const crawl4aiToken = validateOptionalString(obj, 'crawl4aiToken', issues);
      const crawl4aiTokenFile = validateOptionalString(obj, 'crawl4aiTokenFile', issues);
      const searxngLanguage = validateOptionalString(obj, 'searxngLanguage', issues);
      const searxngCategories = validateOptionalString(obj, 'searxngCategories', issues);
      const searxngTimeRange = validateOptionalString(obj, 'searxngTimeRange', issues);
      const searchTimeoutMs = validateOptionalInt(obj, 'searchTimeoutMs', 1, MAX_NODE_TIMER_DELAY_MS, issues);
      const fetchTimeoutMs = validateOptionalInt(obj, 'fetchTimeoutMs', 1, MAX_NODE_TIMER_DELAY_MS, issues);
      const maxFetchConcurrency = validateOptionalInt(obj, 'maxFetchConcurrency', 1, Number.MAX_SAFE_INTEGER, issues);
      const maxOutputChars = validateOptionalInt(obj, 'maxOutputChars', 256, Number.MAX_SAFE_INTEGER, issues);
      const maxSnippetChars = validateOptionalInt(obj, 'maxSnippetChars', 32, Number.MAX_SAFE_INTEGER, issues);
      const cacheTtlSec = validateOptionalInt(obj, 'cacheTtlSec', 0, Math.floor(MAX_NODE_TIMER_DELAY_MS / 1000), issues);
      const fetchCacheTtlSec = validateOptionalInt(obj, 'fetchCacheTtlSec', 0, Math.floor(MAX_NODE_TIMER_DELAY_MS / 1000), issues);
      const searchCacheMaxEntries = validateOptionalInt(obj, 'searchCacheMaxEntries', 0, Number.MAX_SAFE_INTEGER, issues);
      const fetchCacheMaxEntries = validateOptionalInt(obj, 'fetchCacheMaxEntries', 0, Number.MAX_SAFE_INTEGER, issues);
      const directTextFastPath = validateOptionalBoolean(obj, 'directTextFastPath', issues);
      const maxDirectBytes = validateOptionalInt(obj, 'maxDirectBytes', 1, Number.MAX_SAFE_INTEGER, issues);
      const minFitMarkdownChars = validateOptionalInt(obj, 'minFitMarkdownChars', 0, Number.MAX_SAFE_INTEGER, issues);
      const userAgent = validateOptionalString(obj, 'userAgent', issues);

      if (issues.length > 0) {
        return { issues };
      }

      const normalized: PluginConfig = {
        ...(searxngUrl !== undefined ? { searxngUrl } : {}),
        ...(crawl4aiUrl !== undefined ? { crawl4aiUrl } : {}),
        ...(crawl4aiToken !== undefined ? { crawl4aiToken } : {}),
        ...(crawl4aiTokenFile !== undefined ? { crawl4aiTokenFile } : {}),
        ...(searxngLanguage !== undefined ? { searxngLanguage } : {}),
        ...(searxngCategories !== undefined ? { searxngCategories } : {}),
        ...(searxngTimeRange !== undefined ? { searxngTimeRange } : {}),
        ...(searchTimeoutMs !== undefined ? { searchTimeoutMs } : {}),
        ...(fetchTimeoutMs !== undefined ? { fetchTimeoutMs } : {}),
        ...(maxFetchConcurrency !== undefined ? { maxFetchConcurrency } : {}),
        ...(maxOutputChars !== undefined ? { maxOutputChars } : {}),
        ...(maxSnippetChars !== undefined ? { maxSnippetChars } : {}),
        ...(cacheTtlSec !== undefined ? { cacheTtlSec } : {}),
        ...(fetchCacheTtlSec !== undefined ? { fetchCacheTtlSec } : {}),
        ...(searchCacheMaxEntries !== undefined ? { searchCacheMaxEntries } : {}),
        ...(fetchCacheMaxEntries !== undefined ? { fetchCacheMaxEntries } : {}),
        ...(directTextFastPath !== undefined ? { directTextFastPath } : {}),
        ...(maxDirectBytes !== undefined ? { maxDirectBytes } : {}),
        ...(minFitMarkdownChars !== undefined ? { minFitMarkdownChars } : {}),
        ...(userAgent !== undefined ? { userAgent } : {}),
      };
      return { value: normalized };
    },
  },
};

function assertPositiveIntRange(name: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`dsh-plugin-search: ${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

/**
 * Resolve plugin configuration with environment-variable defaults and token-file loading.
 */
export function resolveConfig(
  raw: Partial<PluginConfig> = {},
  env: NodeJS.ProcessEnv = process.env,
): ResolvedConfig {
  const searxngUrlRaw =
    raw.searxngUrl !== undefined ? raw.searxngUrl : (env.SEARXNG_URL ?? DEFAULT_SEARXNG_URL);
  const crawl4aiUrlRaw =
    raw.crawl4aiUrl !== undefined ? raw.crawl4aiUrl : (env.CRAWL4AI_URL ?? DEFAULT_CRAWL4AI_URL);

  const { token: crawl4aiToken, warning: tokenFileWarning } = resolveToken(raw, env);

  const searchTimeoutMs = assertPositiveIntRange(
    'searchTimeoutMs',
    raw.searchTimeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS,
    1,
    MAX_NODE_TIMER_DELAY_MS,
  );
  const fetchTimeoutMs = assertPositiveIntRange(
    'fetchTimeoutMs',
    raw.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
    1,
    MAX_NODE_TIMER_DELAY_MS,
  );
  const maxFetchConcurrency = assertPositiveIntRange(
    'maxFetchConcurrency',
    raw.maxFetchConcurrency ?? DEFAULT_MAX_FETCH_CONCURRENCY,
    1,
    Number.MAX_SAFE_INTEGER,
  );
  const maxOutputChars = assertPositiveIntRange(
    'maxOutputChars',
    raw.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS,
    256,
    Number.MAX_SAFE_INTEGER,
  );
  const maxSnippetChars = assertPositiveIntRange(
    'maxSnippetChars',
    raw.maxSnippetChars ?? DEFAULT_MAX_SNIPPET_CHARS,
    32,
    Number.MAX_SAFE_INTEGER,
  );
  const maxTtlSec = Math.floor(MAX_NODE_TIMER_DELAY_MS / 1000);
  const cacheTtlSec = assertPositiveIntRange(
    'cacheTtlSec',
    raw.cacheTtlSec ?? DEFAULT_SEARCH_CACHE_TTL_SEC,
    0,
    maxTtlSec,
  );
  const fetchCacheTtlSec = assertPositiveIntRange(
    'fetchCacheTtlSec',
    raw.fetchCacheTtlSec ?? (raw.cacheTtlSec !== undefined ? raw.cacheTtlSec : DEFAULT_FETCH_CACHE_TTL_SEC),
    0,
    maxTtlSec,
  );
  const searchCacheMaxEntries = assertPositiveIntRange(
    'searchCacheMaxEntries',
    raw.searchCacheMaxEntries ?? DEFAULT_SEARCH_CACHE_MAX_ENTRIES,
    0,
    Number.MAX_SAFE_INTEGER,
  );
  const fetchCacheMaxEntries = assertPositiveIntRange(
    'fetchCacheMaxEntries',
    raw.fetchCacheMaxEntries ?? DEFAULT_FETCH_CACHE_MAX_ENTRIES,
    0,
    Number.MAX_SAFE_INTEGER,
  );
  const maxDirectBytes = assertPositiveIntRange(
    'maxDirectBytes',
    raw.maxDirectBytes ?? DEFAULT_MAX_DIRECT_BYTES,
    1,
    Number.MAX_SAFE_INTEGER,
  );
  const minFitMarkdownChars = assertPositiveIntRange(
    'minFitMarkdownChars',
    raw.minFitMarkdownChars ?? DEFAULT_MIN_FIT_MARKDOWN_CHARS,
    0,
    Number.MAX_SAFE_INTEGER,
  );

  return {
    searxngUrl: normalizeBaseUrl(searxngUrlRaw),
    crawl4aiUrl: normalizeBaseUrl(crawl4aiUrlRaw),
    crawl4aiToken,
    tokenFileWarning,
    searxngLanguage: nonEmptyTrimmed(raw.searxngLanguage),
    searxngCategories: nonEmptyTrimmed(raw.searxngCategories),
    searxngTimeRange: nonEmptyTrimmed(raw.searxngTimeRange),
    searchTimeoutMs,
    fetchTimeoutMs,
    maxFetchConcurrency,
    maxOutputChars,
    maxSnippetChars,
    cacheTtlSec,
    fetchCacheTtlSec,
    searchCacheTtlMs: cacheTtlSec * 1000,
    fetchCacheTtlMs: fetchCacheTtlSec * 1000,
    searchCacheMaxEntries,
    fetchCacheMaxEntries,
    directTextFastPath: raw.directTextFastPath ?? DEFAULT_DIRECT_TEXT_FAST_PATH,
    maxDirectBytes,
    minFitMarkdownChars,
    userAgent: nonEmptyTrimmed(raw.userAgent) ?? DEFAULT_USER_AGENT,
  };
}
