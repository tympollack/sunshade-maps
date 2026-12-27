import { describe, expect, it, vi } from "vitest";
import { claimMapClick, isMapClickClaimed, onMapClickClaimed } from "./clickGuard";

describe("clickGuard", () => {
  it("marks an event as claimed and notifies listeners", () => {
    const event = new Event("click");
    const listener = vi.fn();
    const unsubscribe = onMapClickClaimed(listener);

    expect(isMapClickClaimed(event)).toBe(false);
    claimMapClick(event);
    expect(isMapClickClaimed(event)).toBe(true);
    expect(listener).toHaveBeenCalledWith(event);

    unsubscribe();
    const second = new Event("click");
    claimMapClick(second);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(isMapClickClaimed(second)).toBe(true);
  });

  it("ignores nullish events safely", () => {
    expect(() => claimMapClick(null)).not.toThrow();
    expect(isMapClickClaimed(undefined)).toBe(false);
  });
});
