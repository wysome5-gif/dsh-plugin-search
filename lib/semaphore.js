/**
 * Lightweight FIFO in-memory semaphore with AbortSignal cancellation and idempotent release.
 */
import { createWebError } from './config.js';
export class Semaphore {
    maxConcurrency;
    active = 0;
    waiters = [];
    constructor(maxConcurrency) {
        if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
            throw new Error(`dsh-plugin-search: maxConcurrency must be an integer >= 1`);
        }
        this.maxConcurrency = maxConcurrency;
    }
    get inFlight() {
        return this.active;
    }
    get queued() {
        return this.waiters.length;
    }
    async acquire(signal) {
        if (signal?.aborted) {
            throw createWebError('web fetch aborted while waiting for concurrency slot', 'WEB_ABORTED', {
                cause: signal.reason,
            });
        }
        if (this.active < this.maxConcurrency && this.waiters.length === 0) {
            this.active += 1;
            return this.createReleaser();
        }
        return await new Promise((resolve, reject) => {
            let settled = false;
            const onAbort = () => {
                if (settled)
                    return;
                settled = true;
                const idx = this.waiters.indexOf(waiter);
                if (idx !== -1) {
                    this.waiters.splice(idx, 1);
                }
                reject(createWebError('web fetch aborted while waiting for concurrency slot', 'WEB_ABORTED', {
                    cause: signal?.reason,
                }));
            };
            const waiter = {
                grant: () => {
                    if (settled)
                        return;
                    settled = true;
                    waiter.cleanup();
                    resolve(this.createReleaser());
                },
                cleanup: () => {
                    signal?.removeEventListener('abort', onAbort);
                },
            };
            this.waiters.push(waiter);
            signal?.addEventListener('abort', onAbort, { once: true });
        });
    }
    async run(fn, signal) {
        const release = await this.acquire(signal);
        try {
            return await fn();
        }
        finally {
            release();
        }
    }
    createReleaser() {
        let released = false;
        return () => {
            if (released)
                return;
            released = true;
            const next = this.waiters.shift();
            if (next !== undefined) {
                // Transfer the active slot directly to the next FIFO waiter.
                next.grant();
                return;
            }
            this.active = Math.max(0, this.active - 1);
        };
    }
}
//# sourceMappingURL=semaphore.js.map