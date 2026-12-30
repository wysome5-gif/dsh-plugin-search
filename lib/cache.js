/**
 * Minimal O(1) in-memory LRU cache with per-entry TTL expiration.
 * Uses JavaScript `Map` insertion order: the first key is least-recently used,
 * and the last key is most-recently used.
 */
export class LruCache {
    store = new Map();
    maxEntries;
    defaultTtlMs;
    now;
    constructor(maxEntries, defaultTtlMs, now = Date.now) {
        this.maxEntries = Math.max(0, Math.floor(maxEntries));
        this.defaultTtlMs = Math.max(0, defaultTtlMs);
        this.now = now;
    }
    get size() {
        return this.store.size;
    }
    get(key) {
        const entry = this.store.get(key);
        if (entry === undefined)
            return undefined;
        if (this.now() >= entry.expiresAt) {
            this.store.delete(key);
            return undefined;
        }
        // Promote entry to most-recently used position in O(1).
        this.store.delete(key);
        this.store.set(key, entry);
        return entry.value;
    }
    set(key, value, ttlMs = this.defaultTtlMs) {
        if (this.maxEntries <= 0 || ttlMs <= 0 || !Number.isFinite(ttlMs))
            return;
        const now = this.now();
        const expiresAt = now + ttlMs;
        if (this.store.has(key)) {
            this.store.delete(key);
            this.store.set(key, { value, expiresAt });
            return;
        }
        if (this.store.size >= this.maxEntries) {
            this.pruneExpired(now);
        }
        while (this.store.size >= this.maxEntries) {
            const oldestKey = this.store.keys().next().value;
            if (oldestKey === undefined)
                break;
            this.store.delete(oldestKey);
        }
        this.store.set(key, { value, expiresAt });
    }
    delete(key) {
        return this.store.delete(key);
    }
    clear() {
        this.store.clear();
    }
    pruneExpired(now = this.now()) {
        let removed = 0;
        for (const [key, entry] of this.store) {
            if (now >= entry.expiresAt) {
                this.store.delete(key);
                removed += 1;
            }
        }
        return removed;
    }
}
//# sourceMappingURL=cache.js.map