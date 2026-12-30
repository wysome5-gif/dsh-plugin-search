import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { LruCache } from '../lib/cache.js';
import { Semaphore } from '../lib/semaphore.js';
import {
  assertSafeTargetUrl,
  isBlockedIp,
  isBlockedIpv4,
  isBlockedIpv6,
} from '../lib/ssrf.js';
import {
  Config,
  Crawl4AiFetchProvider,
  SearxngSearchProvider,
  apply,
  canonicalizeSearchUrl,
  cleanSnippet,
  extractCrawl4AiMarkdown,
  formatMarkdownOutput,
  isDirectTextUrl,
  parseSearxngResults,
  redactSecrets,
  resolveConfig,
} from '../lib/index.js';

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

function publicLookup() {
  return async () => [{ address: '93.184.216.34', family: 4 }];
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('SSRF: blocks non-HTTP(S) schemes and embedded credentials', async () => {
  for (const bad of ['file:///etc/passwd', 'ftp://example.com/file', 'javascript:alert(1)']) {
    await assert.rejects(
      () => assertSafeTargetUrl(bad, { lookup: publicLookup() }),
      (err) => err.code === 'WEB_INVALID_URL',
    );
  }
  await assert.rejects(
    () => assertSafeTargetUrl('https://user:pass@example.com/secret', { lookup: publicLookup() }),
    (err) => err.code === 'WEB_BLOCKED_URL',
  );
  await assert.rejects(
    () => assertSafeTargetUrl('http://onlyuser@example.com/', { lookup: publicLookup() }),
    (err) => err.code === 'WEB_BLOCKED_URL',
  );
});

test('SSRF: blocks local hostnames and private/reserved IPv4 & numeric forms', async () => {
  const blockedUrls = [
    'http://localhost:8080/',
    'http://sub.localhost/',
    'http://printer.local/',
    'http://metadata.internal/',
    'http://router.home.arpa/',
    'http://127.0.0.1/',
    'http://127.255.255.254/',
    'http://127.1/',
    'http://2130706433/',
    'http://10.0.0.1/',
    'http://172.16.0.1/',
    'http://172.31.255.254/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://0.0.0.0/',
    'http://100.64.0.1/',
    'http://224.0.0.1/',
    'http://255.255.255.255/',
  ];
  for (const target of blockedUrls) {
    await assert.rejects(
      () => assertSafeTargetUrl(target, { lookup: publicLookup() }),
      (err) => err.code === 'WEB_BLOCKED_URL',
      `expected ${target} to be blocked`,
    );
  }

  assert.equal(isBlockedIpv4('93.184.216.34'), false);
  assert.equal(isBlockedIpv4('172.15.255.255'), false);
  assert.equal(isBlockedIpv4('172.32.0.1'), false);
  assert.equal(isBlockedIpv4('192.168.0.1'), true);
  assert.equal(isBlockedIpv4('not-an-ip'), true);
});

test('SSRF: blocks private/mapped/translated IPv6 and allows public IPv6', async () => {
  const blockedIps = [
    '::1',
    '::',
    'fc00::1',
    'fd12:3456:789a::1',
    'fe80::1',
    'fe80::1%en0',
    'ff02::1',
    'fec0::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:192.168.1.1',
    '64:ff9b::127.0.0.1',
    '2002:7f00:1::',
    '2001:db8::1',
  ];
  for (const ip of blockedIps) {
    assert.equal(isBlockedIp(ip), true, `expected ${ip} to be blocked`);
  }

  assert.equal(isBlockedIpv6('2606:4700:4700::1111'), false);
  assert.equal(isBlockedIp('2606:4700:4700::1111'), false);
  assert.equal(isBlockedIp('::ffff:93.184.216.34'), false);
  assert.equal(isBlockedIp('[::1]'), true);

  const ok = await assertSafeTargetUrl('https://[2606:4700:4700::1111]/docs', {
    lookup: publicLookup(),
  });
  assert.equal(ok.hostname, '2606:4700:4700::1111');
});

test('SSRF: blocks mixed DNS records and never calls Crawl4AI', async () => {
  let called = 0;
  const config = resolveConfig({ crawl4aiToken: 'tok-ssrf-test' }, {});
  const provider = new Crawl4AiFetchProvider(config, {
    lookup: async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ],
    fetchImpl: async () => {
      called += 1;
      return jsonResponse({ markdown: 'should never happen' });
    },
  });

  await assert.rejects(
    () => provider.fetch({ url: 'https://dual.example.com/page' }),
    (err) => err.code === 'WEB_BLOCKED_URL',
  );
  assert.equal(called, 0);
});

test('SSRF: direct text fast path blocks redirect to private IP', async () => {
  const requests = [];
  const config = resolveConfig({ crawl4aiToken: 'tok-redir-test', directTextFastPath: true }, {});
  const provider = new Crawl4AiFetchProvider(config, {
    lookup: async (host) => {
      if (host === 'public.example.com') return [{ address: '93.184.216.34', family: 4 }];
      return [{ address: '127.0.0.1', family: 4 }];
    },
    fetchImpl: async (input) => {
      requests.push(String(input));
      return new Response(null, {
        status: 302,
        headers: { location: 'http://127.0.0.1:8080/secret.txt' },
      });
    },
  });

  await assert.rejects(
    () => provider.fetch({ url: 'https://public.example.com/readme.md' }),
    (err) => err.code === 'WEB_BLOCKED_URL',
  );
  assert.equal(requests.length, 1);
});

test('SearXNG: URL canonicalization, dedup, score sorting, and snippet cleaning', () => {
  const c1 = canonicalizeSearchUrl('https://example.com/doc/?b=2&utm_source=x&a=1&fbclid=123#intro');
  const c2 = canonicalizeSearchUrl('https://example.com/doc?a=1&spm=999&b=2#other');
  assert.ok(c1 && c2);
  assert.equal(c1.dedupKey, c2.dedupKey);
  assert.equal(c1.displayUrl.includes('utm_source'), false);
  assert.equal(c1.displayUrl.includes('fbclid'), false);
  assert.equal(c1.displayUrl.includes('#'), false);
  assert.equal(canonicalizeSearchUrl(''), undefined);
  assert.equal(canonicalizeSearchUrl('javascript:void(0)'), undefined);

  const snippet = cleanSnippet('  hello \n\n  world   '.repeat(60), 400);
  assert.ok(snippet.length <= 400);
  assert.equal(snippet.includes('\n'), false);
  assert.ok(snippet.endsWith('…'));

  const parsed = parseSearxngResults(
    {
      results: [
        { url: '', title: 'empty' },
        { url: 'ftp://example.com/a', title: 'bad scheme' },
        {
          url: 'https://example.com/article?utm_medium=email&id=7#top',
          title: 'Low Score',
          content: '  old   duplicate  ',
          score: 0.4,
        },
        {
          url: 'https://example.com/article?id=7&spm=abc',
          title: 'High Score',
          content: '  winner   snippet   with   spaces  ',
          score: 2.5,
          publishedDate: '2026-10-01T12:00:00Z',
        },
        {
          url: 'https://other.example.org/guide',
          title: 'Second',
          content: 'second body',
          score: 1.2,
        },
      ],
    },
    400,
  );

  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].title, 'High Score');
  assert.equal(parsed[0].snippet, 'winner snippet with spaces');
  assert.equal(parsed[0].publishedAt, '2026-10-01T12:00:00.000Z');
  assert.equal(parsed[0].url, 'https://example.com/article?id=7');
  assert.equal(parsed[1].title, 'Second');
});

test('SearXNG: query params, LRU cache, TTL, empty non-caching, maxResults, and cancellation', async () => {
  let now = 1_000;
  let calls = 0;
  const seenUrls = [];
  const config = resolveConfig(
    {
      searxngUrl: 'http://127.0.0.1:8080/',
      searxngLanguage: 'zh-CN',
      searxngCategories: 'general',
      searxngTimeRange: 'month',
      cacheTtlSec: 300,
      searchCacheMaxEntries: 2,
      searchTimeoutMs: 500,
    },
    {},
  );

  const provider = new SearxngSearchProvider(config, {
    now: () => now,
    fetchImpl: async (input) => {
      calls += 1;
      const url = new URL(String(input));
      seenUrls.push(url);
      if (url.searchParams.get('q') === 'empty') {
        return jsonResponse({ results: [] });
      }
      return jsonResponse({
        results: [
          { url: 'https://a.example.com', title: 'A', score: 3 },
          { url: 'https://b.example.com', title: 'B', score: 2 },
          { url: 'https://c.example.com', title: 'C', score: 1 },
        ],
      });
    },
  });

  // available() and ready() must not hit network
  assert.equal(provider.available(), true);
  assert.equal(await provider.ready(undefined), true);
  assert.equal(calls, 0);

  const r1 = await provider.search({ query: 'dsh plugin', maxResults: 2 });
  assert.equal(calls, 1);
  assert.equal(r1.sources.length, 2);
  assert.equal(r1.truncated, true);
  assert.equal(seenUrls[0].pathname, '/search');
  assert.equal(seenUrls[0].searchParams.get('format'), 'json');
  assert.equal(seenUrls[0].searchParams.get('language'), 'zh-CN');
  assert.equal(seenUrls[0].searchParams.get('categories'), 'general');
  assert.equal(seenUrls[0].searchParams.get('time_range'), 'month');

  // Cache hit returns full untruncated data when caller asks for more
  const r2 = await provider.search({ query: 'dsh plugin', maxResults: 5 });
  assert.equal(calls, 1);
  assert.equal(r2.sources.length, 3);
  assert.equal(r2.truncated, false);

  // Empty result must NOT be cached
  await provider.search({ query: 'empty' });
  await provider.search({ query: 'empty' });
  assert.equal(calls, 3);

  // TTL expiry triggers refetch
  now += 300_001;
  await provider.search({ query: 'dsh plugin' });
  assert.equal(calls, 4);

  // Pre-aborted signal returns WEB_ABORTED without fetching
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => provider.search({ query: 'aborted' }, ac.signal),
    (err) => err.code === 'WEB_ABORTED',
  );
  assert.equal(calls, 4);
});

test('LruCache: evicts least-recently used entry and expires by TTL', () => {
  let now = 0;
  const cache = new LruCache(2, 1000, () => now);
  cache.set('a', 1);
  cache.set('b', 2);
  assert.equal(cache.get('a'), 1); // promote 'a'; 'b' is now LRU
  cache.set('c', 3); // should evict 'b'
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('c'), 3);
  now = 1000;
  assert.equal(cache.get('a'), undefined);
});

test('Crawl4AI: sends Bearer token, blocks redirects, parses multiple formats, and falls back fit->raw', async () => {
  const token = 'secret-crawl4ai-token-xyz';
  const bodies = [];
  const authHeaders = [];
  const redirects = [];

  const config = resolveConfig(
    {
      crawl4aiUrl: 'http://127.0.0.1:11235',
      crawl4aiToken: token,
      maxOutputChars: 24000,
      fetchCacheTtlSec: 600,
    },
    {},
  );

  // 1) Multi-version extraction helpers
  assert.equal(
    extractCrawl4AiMarkdown({ markdown: 'plain md' }, 'fit').markdown,
    'plain md',
  );
  assert.equal(
    extractCrawl4AiMarkdown(
      { markdown: { fit_markdown: 'fit only', raw_markdown: 'raw full' } },
      'fit',
    ).markdown,
    'fit only',
  );
  assert.equal(
    extractCrawl4AiMarkdown(
      { markdown: { fit_markdown: 'fit only', raw_markdown: 'raw full' } },
      'raw',
    ).markdown,
    'raw full',
  );
  assert.equal(
    extractCrawl4AiMarkdown({ result: { markdown: 'nested v1' } }, 'fit').markdown,
    'nested v1',
  );

  // 2) fit -> raw fallback when cleaned fit < 200 chars
  const richRaw = 'R'.repeat(350);
  const provider = new Crawl4AiFetchProvider(config, {
    lookup: publicLookup(),
    fetchImpl: async (_input, init) => {
      const headers = new Headers(init?.headers);
      authHeaders.push(headers.get('authorization'));
      redirects.push(init?.redirect);
      const parsed = JSON.parse(String(init?.body ?? '{}'));
      bodies.push(parsed);
      if (parsed.f === 'fit') {
        return jsonResponse({ markdown: { fit_markdown: 'too short', raw_markdown: '' } });
      }
      return jsonResponse({ markdown: { fit_markdown: 'too short', raw_markdown: richRaw } });
    },
  });

  const result = await provider.fetch({ url: 'https://example.com/article' });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].f, 'fit');
  assert.equal(bodies[1].f, 'raw');
  assert.equal(authHeaders[0], `Bearer ${token}`);
  assert.equal(redirects[0], 'manual');
  assert.equal(result.body.kind, 'text');
  assert.equal(result.body.content, richRaw);
  assert.equal(result.truncated, false);

  // Cache hit should not trigger another request
  const cached = await provider.fetch({ url: 'https://example.com/article' });
  assert.equal(bodies.length, 2);
  assert.equal(cached.body.content, richRaw);

  // 3) No fallback when fit >= 200 chars
  let singleCalls = 0;
  const richFit = 'F'.repeat(250);
  const singleProvider = new Crawl4AiFetchProvider(config, {
    lookup: publicLookup(),
    fetchImpl: async () => {
      singleCalls += 1;
      return jsonResponse({ markdown: richFit });
    },
  });
  const singleResult = await singleProvider.fetch({ url: 'https://example.com/long' });
  assert.equal(singleCalls, 1);
  assert.equal(singleResult.body.content, richFit);

  // 4) Credential-bearing 3xx redirects are blocked immediately
  const redirectProvider = new Crawl4AiFetchProvider(config, {
    lookup: publicLookup(),
    fetchImpl: async () =>
      new Response(null, { status: 307, headers: { location: 'https://evil.example.com/steal' } }),
  });
  await assert.rejects(
    () => redirectProvider.fetch({ url: 'https://example.com/redirect-me' }),
    (err) => err.code === 'WEB_REDIRECT_BLOCKED',
  );
});

test('Crawl4AI: direct-fetch fast path skips browser, caps bytes, and falls back on HTML', async () => {
  assert.equal(isDirectTextUrl(new URL('https://example.com/README.md')), true);
  assert.equal(isDirectTextUrl(new URL('https://example.com/robots.txt')), true);
  assert.equal(isDirectTextUrl(new URL('https://example.com/data.json')), true);
  assert.equal(isDirectTextUrl(new URL('https://example.com/page.html')), false);

  const calls = [];
  const config = resolveConfig(
    {
      crawl4aiToken: 'tok-direct',
      directTextFastPath: true,
      maxDirectBytes: 20,
      maxOutputChars: 500,
    },
    {},
  );
  const provider = new Crawl4AiFetchProvider(config, {
    lookup: publicLookup(),
    fetchImpl: async (input, init) => {
      calls.push({ url: String(input), method: init?.method });
      const u = String(input);
      if (u.endsWith('/notes.md')) {
        return new Response('0123456789abcdefghijklmnopqrstuvwxyz', {
          status: 200,
          headers: { 'content-type': 'text/markdown; charset=utf-8' },
        });
      }
      if (u.endsWith('/fake.txt')) {
        return new Response('<html><body>not really text</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      return jsonResponse({ markdown: 'Rendered by Crawl4AI '.repeat(20) });
    },
  });

  // Pure markdown direct fetch skips Crawl4AI and caps bytes
  const md = await provider.fetch({ url: 'https://example.com/notes.md' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.equal(md.truncated, true);
  assert.equal(md.body.content.length, 20);

  // HTML served at .txt URL falls through to Crawl4AI
  const fallback = await provider.fetch({ url: 'https://example.com/fake.txt' });
  assert.equal(calls.length, 3);
  assert.equal(calls[1].method, 'GET');
  assert.equal(calls[2].method, 'POST');
  assert.ok(fallback.body.content.includes('Rendered by Crawl4AI'));
});

test('Crawl4AI: compresses blank lines and appends truncation footer', () => {
  const formatted = formatMarkdownOutput('line1   \r\n\r\n\r\n\r\nline2\n\n\n\n' + 'a'.repeat(500), 260);
  assert.equal(formatted.truncated, true);
  assert.ok(formatted.content.length <= 260);
  assert.ok(formatted.content.startsWith('line1\n\nline2\n\n'));
  assert.ok(formatted.content.includes('[内容已截断：'));
});

test('Semaphore: enforces maxConcurrency, supports queued abort, and idempotent release', async () => {
  const sem = new Semaphore(2);
  let active = 0;
  let maxObserved = 0;
  const gates = [deferred(), deferred(), deferred(), deferred(), deferred()];

  const tasks = gates.map((gate, i) =>
    sem.run(async () => {
      active += 1;
      maxObserved = Math.max(maxObserved, active);
      await gate.promise;
      active -= 1;
      return i;
    }),
  );

  // Let event loop grant initial 2 slots
  await Promise.resolve();
  assert.equal(sem.inFlight, 2);
  assert.equal(sem.queued, 3);

  // Release first 2 -> next 2 start
  gates[0].resolve();
  gates[1].resolve();
  await Promise.resolve();
  await Promise.resolve();
  gates[2].resolve();
  gates[3].resolve();
  gates[4].resolve();
  const out = await Promise.all(tasks);
  assert.deepEqual(out, [0, 1, 2, 3, 4]);
  assert.equal(maxObserved, 2);
  assert.equal(sem.inFlight, 0);

  // Abort while queued must reject with WEB_ABORTED without stalling next waiter
  const gHold = deferred();
  const holdRelease = await sem.acquire();
  const holdRelease2 = await sem.acquire();
  const ac = new AbortController();
  const abortedWaiter = sem.acquire(ac.signal);
  const nextWaiter = sem.acquire();
  ac.abort();

  await assert.rejects(abortedWaiter, (err) => err.code === 'WEB_ABORTED');
  // Idempotent double-release must not decrement below active count or leak extra slots
  holdRelease();
  holdRelease();
  const gotNext = await nextWaiter;
  assert.equal(sem.inFlight, 2);
  gotNext();
  holdRelease2();
  gHold.resolve();
  assert.equal(sem.inFlight, 0);
});

test('Config, token file loading, Standard Schema v1, and secret redaction', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-search-test-'));
  const tokenFile = path.join(tmpDir, 'crawl4ai.token');
  fs.writeFileSync(tokenFile, '\uFEFF# comment line\nsuper-secret-token+abc/123=\n', 'utf8');

  try {
    // Env fallbacks
    const fromEnv = resolveConfig(
      {},
      {
        SEARXNG_URL: 'http://searx:8080/',
        CRAWL4AI_URL: 'http://crawl:11235/',
        CRAWL4AI_API_TOKEN: 'env-token-987654321',
      },
    );
    assert.equal(fromEnv.searxngUrl, 'http://searx:8080');
    assert.equal(fromEnv.crawl4aiUrl, 'http://crawl:11235');
    assert.equal(fromEnv.crawl4aiToken, 'env-token-987654321');
    assert.equal(fromEnv.searchCacheTtlMs, 300_000);
    assert.equal(fromEnv.fetchCacheTtlMs, 600_000);

    // Token file via crawl4aiToken path
    const fromTokenPath = resolveConfig({ crawl4aiToken: tokenFile }, {});
    assert.equal(fromTokenPath.crawl4aiToken, 'super-secret-token+abc/123=');

    // Token file via crawl4aiTokenFile
    const fromTokenFileField = resolveConfig({ crawl4aiTokenFile: tokenFile }, {});
    assert.equal(fromTokenFileField.crawl4aiToken, 'super-secret-token+abc/123=');

    // Missing token file never treats path as bearer token
    const missing = resolveConfig({ crawl4aiToken: '~/definitely-missing-crawl4ai.token' }, {});
    assert.equal(missing.crawl4aiToken, undefined);
    assert.ok(missing.tokenFileWarning);

    // cacheTtlSec: 0 disables both caches unless fetchCacheTtlSec overrides
    const noCache = resolveConfig({ cacheTtlSec: 0 }, {});
    assert.equal(noCache.searchCacheTtlMs, 0);
    assert.equal(noCache.fetchCacheTtlMs, 0);

    // Standard Schema validation
    const validRes = Config['~standard'].validate({
      searxngUrl: 'http://127.0.0.1:8080',
      maxFetchConcurrency: 3,
      directTextFastPath: false,
    });
    assert.equal(validRes.issues, undefined);

    const invalidRes = Config['~standard'].validate({
      searxngUrl: 'ftp://invalid.local',
      maxFetchConcurrency: 0,
      searchTimeoutMs: -1,
      directTextFastPath: 'yes',
    });
    assert.ok(Array.isArray(invalidRes.issues) && invalidRes.issues.length === 4);

    // Token redaction (raw, URL-encoded, and Authorization Bearer patterns)
    const secret = 'tok+with/special=chars999';
    const encoded = encodeURIComponent(secret);
    const scrubbed = redactSecrets(
      `err=${secret} enc=${encoded} Authorization: Bearer another-secret-token-xyz`,
      [secret],
    );
    assert.equal(scrubbed.includes(secret), false);
    assert.equal(scrubbed.includes(encoded), false);
    assert.equal(scrubbed.includes('another-secret-token-xyz'), false);
    assert.ok(scrubbed.includes('[REDACTED]'));

    // Crawl4AI error body & thrown error must redact token
    const warnings = [];
    const provider = new Crawl4AiFetchProvider(
      resolveConfig({ crawl4aiToken: secret }, {}),
      {
        lookup: publicLookup(),
        logger: { warn: (m) => warnings.push(String(m)) },
        fetchImpl: async () =>
          new Response(`Unauthorized for ${secret} and ${encoded}`, { status: 401 }),
      },
    );
    assert.equal(provider.available(), true);
    assert.equal(await provider.ready(undefined), true);
    await assert.rejects(
      () => provider.fetch({ url: 'https://example.com/private-err' }),
      (err) => {
        assert.equal(err.code, 'WEB_PROVIDER_ERROR');
        assert.equal(err.message.includes(secret), false);
        assert.equal(err.message.includes(encoded), false);
        assert.ok(err.message.includes('[REDACTED]'));
        return true;
      },
    );

    // Provider without token is unavailable locally without network call
    let touched = 0;
    const unauthProvider = new Crawl4AiFetchProvider(
      resolveConfig({ crawl4aiToken: undefined }, {}),
      {
        fetchImpl: async () => {
          touched += 1;
          return jsonResponse({});
        },
      },
    );
    assert.equal(unauthProvider.available(), false);
    assert.equal(await unauthProvider.ready(undefined), false);
    assert.equal(touched, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Plugin apply: registers only searxng and crawl4ai on ctx.web and disposes via ctx.effect', () => {
  const registeredSearch = new Map();
  const registeredFetch = new Map();
  const cleanups = [];
  let toolsTouched = false;

  const ctx = {
    web: {
      registerSearchProvider(p) {
        registeredSearch.set(p.id, p);
        return () => registeredSearch.delete(p.id);
      },
      registerFetchProvider(p) {
        registeredFetch.set(p.id, p);
        return () => registeredFetch.delete(p.id);
      },
    },
    get tools() {
      toolsTouched = true;
      throw new Error('must not touch ctx.tools');
    },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === 'function') cleanups.push(dispose);
      return async () => {
        if (typeof dispose === 'function') dispose();
      };
    },
  };

  apply(ctx, {
    searxngUrl: 'http://127.0.0.1:8080',
    crawl4aiUrl: 'http://127.0.0.1:11235',
    crawl4aiToken: 'tok-apply-test',
  });

  assert.equal(toolsTouched, false);
  assert.deepEqual([...registeredSearch.keys()], ['searxng']);
  assert.deepEqual([...registeredFetch.keys()], ['crawl4ai']);
  assert.equal(cleanups.length, 1);

  cleanups[0]();
  assert.equal(registeredSearch.size, 0);
  assert.equal(registeredFetch.size, 0);
});
