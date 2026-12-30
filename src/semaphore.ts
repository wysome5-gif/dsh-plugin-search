/**
 * Lightweight FIFO in-memory semaphore with AbortSignal cancellation and idempotent release.
 */

import { createWebError } from './config.js';

interface Waiter {
  grant: () => void;
  cleanup: () => void;
}

export class Semaphore {
  private readonly maxConcurrency: number;
  private active = 0;
  private readonly waiters: Waiter[] = [];

  constructor(maxConcurrency: number) {
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
      throw new Error(`dsh-plugin-search: maxConcurrency must be an integer >= 1`);
    }
    this.maxConcurrency = maxConcurrency;
  }

  get inFlight(): number {
    return this.active;
  }

  get queued(): number {
    return this.waiters.length;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw createWebError('web fetch aborted while waiting for concurrency slot', 'WEB_ABORTED', {
        cause: signal.reason,
      });
    }

    if (this.active < this.maxConcurrency && this.waiters.length === 0) {
      this.active += 1;
      return this.createReleaser();
    }

    return await new Promise<() => void>((resolve, reject) => {
      let settled = false;

      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        const idx = this.waiters.indexOf(waiter);
        if (idx !== -1) {
          this.waiters.splice(idx, 1);
        }
        reject(
          createWebError('web fetch aborted while waiting for concurrency slot', 'WEB_ABORTED', {
            cause: signal?.reason,
          }),
        );
      };

      const waiter: Waiter = {
        grant: () => {
          if (settled) return;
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

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private createReleaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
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
