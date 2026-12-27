/**
 * Exponential backoff tracker with a hard retry cap so failing API routes (e.g. HTTP 502)
 * do not flood the browser console or upstream server on pan/zoom or timer ticks.
 */
export interface BackoffOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  maxFailures?: number;
}

export class RetryBackoff {
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly maxFailures: number;
  private failures = 0;
  private nextAllowedAt = 0;

  constructor(options: BackoffOptions = {}) {
    this.baseDelayMs = options.baseDelayMs ?? 2_000;
    this.maxDelayMs = options.maxDelayMs ?? 30_000;
    this.maxFailures = options.maxFailures ?? 3;
  }

  get failureCount(): number {
    return this.failures;
  }

  get exhausted(): boolean {
    return this.failures >= this.maxFailures;
  }

  canAttempt(now = Date.now()): boolean {
    if (this.exhausted) return false;
    return now >= this.nextAllowedAt;
  }

  remainingMs(now = Date.now()): number {
    if (this.exhausted) return Number.POSITIVE_INFINITY;
    return Math.max(0, this.nextAllowedAt - now);
  }

  /** Records a failure and returns the next retry delay in ms (`null` once exhausted). */
  recordFailure(now = Date.now()): number | null {
    this.failures += 1;
    if (this.exhausted) {
      this.nextAllowedAt = Number.POSITIVE_INFINITY;
      return null;
    }
    const delay = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** (this.failures - 1));
    this.nextAllowedAt = now + delay;
    return delay;
  }

  reset(): void {
    this.failures = 0;
    this.nextAllowedAt = 0;
  }
}
