/**
 * DeepSeek Harness native web-seam plugin (`dsh-plugin-search`).
 * Registers only `searxng` (search) and `crawl4ai` (fetch) providers on `ctx.web`,
 * reusing `@deepseek-ai/dsh-tool-web`'s `web_search` / `web_fetch` contracts and UI.
 */
import { Config, createWebError, expandHomePath, isValidHttpUrl, isWebError, redactSecrets, resolveConfig, } from './config.js';
import { CRAWL4AI_PROVIDER_ID, Crawl4AiFetchProvider, cleanMarkdownText, extractCrawl4AiMarkdown, formatMarkdownOutput, isDirectTextUrl, } from './crawl4ai.js';
import { SEARXNG_PROVIDER_ID, SearxngSearchProvider, canonicalizeSearchUrl, cleanSnippet, parseSearxngResults, } from './searxng.js';
export const name = 'dsh-plugin-search';
export const inject = ['web'];
export { Config, resolveConfig, redactSecrets, expandHomePath, isValidHttpUrl, createWebError, isWebError, SEARXNG_PROVIDER_ID, SearxngSearchProvider, canonicalizeSearchUrl, cleanSnippet, parseSearxngResults, CRAWL4AI_PROVIDER_ID, Crawl4AiFetchProvider, cleanMarkdownText, extractCrawl4AiMarkdown, formatMarkdownOutput, isDirectTextUrl, };
export function apply(ctx, rawConfig = {}) {
    const config = resolveConfig(rawConfig);
    if (config.tokenFileWarning !== undefined) {
        ctx.logger?.warn?.(config.tokenFileWarning);
    }
    const searchProvider = new SearxngSearchProvider(config);
    const fetchProvider = new Crawl4AiFetchProvider(config, {
        ...(ctx.logger !== undefined ? { logger: ctx.logger } : {}),
    });
    const disposeSearch = ctx.web.registerSearchProvider(searchProvider);
    const disposeFetch = ctx.web.registerFetchProvider(fetchProvider);
    if (typeof ctx.effect === 'function') {
        ctx.effect(() => () => {
            disposeSearch();
            disposeFetch();
            searchProvider.clearCache();
            fetchProvider.clearCache();
        }, 'dsh-plugin-search: providers');
    }
}
//# sourceMappingURL=index.js.map