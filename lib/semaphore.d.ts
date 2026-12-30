/**
 * Lightweight FIFO in-memory semaphore with AbortSignal cancellation and idempotent release.
 */
export declare class Semaphore {
    private readonly maxConcurrency;
    private active;
    private readonly waiters;
    constructor(maxConcurrency: number);
    get inFlight(): number;
    get queued(): number;
    acquire(signal?: AbortSignal): Promise<() => void>;
    run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T>;
    private createReleaser;
}
//# sourceMappingURL=semaphore.d.ts.map