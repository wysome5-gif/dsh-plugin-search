# dsh-plugin-search

Zero-dependency DeepSeek Harness (`dsh`) web search and fetch plugin backed by self-hosted **SearXNG** and **Crawl4AI** services.

- Native `ctx.web` seam integration: registers only `searxng` (search) and `crawl4ai` (fetch) providers and reuses `@deepseek-ai/dsh-tool-web`'s `web_search` / `web_fetch` contracts and UI.
- Zero runtime dependencies: built exclusively with Node.js built-ins (`fetch`, `node:dns/promises`, `node:net`, `AbortSignal`, `node:fs`, `node:os`, `node:path`, `node:url`).
- Prebuilt `lib/*.js` and `lib/*.d.ts` artifacts are included so DSH can install directly from GitHub without running build scripts.

## Features

### SearXNG Search Provider (`id: "searxng"`)
- Calls `GET {searxngUrl}/search?q=<encoded>&format=json` with optional `language`, `categories`, and `time_range`.
- Merges caller `AbortSignal` with a configurable timeout (default `15000ms`).
- Canonicalizes URLs and deduplicates results (strips `utm_*`, `spm`, `fbclid`, etc. and `#fragment`), filters invalid/empty entries, sorts by `score` descending, normalizes whitespace, and truncates snippets (default `400` chars).
- In-memory LRU cache (default `5 min` TTL, max `200` entries); caches only non-empty successes.

### Crawl4AI Fetch Provider (`id: "crawl4ai"`)
- **Pre-flight SSRF protection**: allows only `http:` / `https:`, rejects embedded credentials, local hostnames (`localhost`, `*.local`, `*.internal`, `*.home.arpa`, etc.), and resolves all DNS A/AAAA records (`all: true`) to block loopback, private, link-local, CGNAT, multicast, unspecified, documentation, and IPv4-mapped/translated IPv6 ranges (including `::ffff:0:0/96`, `64:ff9b::/96`, `2002::/16`, `2001::/32`).
- **Concurrency & timeout control**: FIFO in-memory semaphore (default `maxFetchConcurrency: 2`) honoring `AbortSignal` while queued; default `30000ms` fetch timeout.
- **Extraction & fallback**: calls `POST {crawl4aiUrl}/md` with `Authorization: Bearer <token>` and `redirect: 'manual'` (blocks credential-bearing 3xx redirects). Automatically retries with `f: "raw"` when cleaned `f: "fit"` output is shorter than `200` chars, returning whichever is richer as `{ kind: 'text', content }`.
- **Direct text fast path**: optionally fetches plain-text / Markdown / JSON / XML / YAML / CSV URLs directly (with SSRF checks on every redirect hop and response byte capping), falling back to Crawl4AI if the server returns HTML.
- **Output bounding & caching**: compresses consecutive blank lines, appends a clear truncation notice past `maxOutputChars` (default `24000`), and caches successes in memory (default `10 min` TTL, max `100` URLs).
- **Secret redaction**: scrubs raw tokens, URL-encoded tokens, and `Bearer` headers from all thrown errors and warnings; never attaches raw error causes that could leak credentials.

## Installation

### From GitHub (recommended)

```sh
dsh plugin --profile <name> add github:wysome5-gif/dsh-plugin-search
```

### From a local checkout

```sh
dsh plugin --profile <name> add /path/to/dsh-plugin-search
```

## Configuration

### Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `SEARXNG_URL` | `http://127.0.0.1:8080` | Base URL of your SearXNG instance |
| `CRAWL4AI_URL` | `http://127.0.0.1:11235` | Base URL of your Crawl4AI instance |
| `CRAWL4AI_API_TOKEN` | (unset) | Bearer token for Crawl4AI (also accepts a file path like `~/crawl4ai.token`) |
| `CRAWL4AI_API_TOKEN_FILE` | (unset) | Path to a file containing the Crawl4AI Bearer token |

```sh
export SEARXNG_URL="http://127.0.0.1:8080"
export CRAWL4AI_URL="http://127.0.0.1:11235"
export CRAWL4AI_API_TOKEN="<your-crawl4ai-token>"
```

### `cordis.patch.yml` options

The bundled [cordis.patch.yml](./cordis.patch.yml) mounts `dsh-plugin-search` and pins `id: web` to `searchProvider: searxng` and `fetchProvider: crawl4ai`:

| Option | Default | Description |
| --- | --- | --- |
| `searxngUrl` | `$SEARXNG_URL` or `http://127.0.0.1:8080` | SearXNG base URL |
| `crawl4aiUrl` | `$CRAWL4AI_URL` or `http://127.0.0.1:11235` | Crawl4AI base URL |
| `crawl4aiToken` | `$CRAWL4AI_API_TOKEN` | Bearer token or token file path |
| `crawl4aiTokenFile` | `$CRAWL4AI_API_TOKEN_FILE` | Token file path (`~` expansion supported) |
| `searxngLanguage` | (unset) | Optional SearXNG `language` query param |
| `searxngCategories` | (unset) | Optional SearXNG `categories` query param |
| `searxngTimeRange` | (unset) | Optional SearXNG `time_range` query param |
| `searchTimeoutMs` | `15000` | Search timeout in ms |
| `fetchTimeoutMs` | `30000` | Fetch timeout in ms |
| `maxFetchConcurrency` | `2` | Max concurrent Crawl4AI requests |
| `maxOutputChars` | `24000` | Max returned characters for fetched pages |
| `maxSnippetChars` | `400` | Max snippet length per search result |
| `cacheTtlSec` | `300` | SearXNG cache TTL in seconds (`0` disables caching) |
| `fetchCacheTtlSec` | `600` | Crawl4AI cache TTL in seconds (inherits `cacheTtlSec` when set) |
| `searchCacheMaxEntries` | `200` | Max cached search queries |
| `fetchCacheMaxEntries` | `100` | Max cached fetched URLs |
| `directTextFastPath` | `true` | Enable direct HTTP fetch fast path for text/Markdown/JSON URLs |
| `maxDirectBytes` | `2000000` | Byte cap for the direct text fast path |
| `minFitMarkdownChars` | `200` | Threshold below which `f: "fit"` falls back to `f: "raw"` |

> Note: Cordis patches replace a target row's entire `config` object. If you need to preserve other fields on `id: web`, include them explicitly in your profile patch.

## Development & Tests

```sh
# Run unit tests directly (no install required when lib/ is present)
node --test test/*.test.mjs

# Rebuild or typecheck (requires devDependencies)
npm install
npm run typecheck
npm run build
npm test
```

## License

[MIT](./LICENSE)
