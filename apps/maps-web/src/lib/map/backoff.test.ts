import { describe, expect, it } from "vitest";
import { RetryBackoff } from "./backoff";

describe("RetryBackoff", () => {
  it("backs off exponentially and stops after maxFailures", () => {
    const backoff = new RetryBackoff({ baseDelayMs: 1_000, maxDelayMs: 10_000, maxFailures: 3 });
    expect(backoff.canAttempt(0)).toBe(true);
    expect(backoff.remainingMs(0)).toBe(0);

    expect(backoff.recordFailure(0)).toBe(1_000);
    expect(backoff.canAttempt(500)).toBe(false);
    expect(backoff.remainingMs(500)).toBe(500);
    expect(backoff.canAttempt(1_000)).toBe(true);

    expect(backoff.recordFailure(1_000)).toBe(2_000);
    expect(backoff.canAttempt(2_999)).toBe(false);
    expect(backoff.canAttempt(3_000)).toBe(true);

    expect(backoff.recordFailure(3_000)).toBeNull();
    expect(backoff.exhausted).toBe(true);
    expect(backoff.canAttempt(999_999)).toBe(false);
    expect(backoff.remainingMs(999_999)).toBe(Number.POSITIVE_INFINITY);
  });

  it("caps delay at maxDelayMs and resets cleanly", () => {
    const backoff = new RetryBackoff({ baseDelayMs: 2_000, maxDelayMs: 5_000, maxFailures: 4 });
    expect(backoff.recordFailure(0)).toBe(2_000);
    expect(backoff.recordFailure(2_000)).toBe(4_000);
    expect(backoff.recordFailure(6_000)).toBe(5_000);
    backoff.reset();
    expect(backoff.failureCount).toBe(0);
    expect(backoff.exhausted).toBe(false);
    expect(backoff.canAttempt(0)).toBe(true);
  });
});
