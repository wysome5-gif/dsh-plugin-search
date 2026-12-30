/**
 * Minimal O(1) in-memory LRU cache with per-entry TTL expiration.
 * Uses JavaScript `Map` insertion order: the first key is least-recently used,
 * and the last key is most-recently used.
 */
export declare class LruCache<K, V> {
    private readonly store;
    private readonly maxEntries;
    private readonly defaultTtlMs;
    private readonly now;
    constructor(maxEntries: number, defaultTtlMs: number, now?: () => number);
    get size(): number;
    get(key: K): V | undefined;
    set(key: K, value: V, ttlMs?: number): void;
    delete(key: K): boolean;
    clear(): void;
    pruneExpired(now?: number): number;
}
//# sourceMappingURL=cache.d.ts.map