/**
 * Coordinates click ownership between MapCanvas's generic pan-to-click glide and
 * interactive feature handlers (e.g. PatchWork cluster expansion) without adding React state.
 */
const claimedClicks = new WeakSet<Event>();
const cancelListeners = new Set<(event: Event) => void>();

export function claimMapClick(event: Event | undefined | null): void {
  if (!event) return;
  claimedClicks.add(event);
  for (const listener of cancelListeners) listener(event);
}

export function isMapClickClaimed(event: Event | undefined | null): boolean {
  if (!event) return false;
  return claimedClicks.has(event);
}

export function onMapClickClaimed(listener: (event: Event) => void): () => void {
  cancelListeners.add(listener);
  return () => {
    cancelListeners.delete(listener);
  };
}
