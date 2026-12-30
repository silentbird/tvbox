// Per server instance. Only hold successful payloads, never a response or its access token.
export function createReadingCache<T>(limit: number, maxBytes: number, sizeOf: (value: T) => number, ttlMs = 180_000) {
  const entries = new Map<string, { value: T; expires: number }>();
  const pending = new Map<string, Promise<T>>();

  function prune() {
    const now = Date.now();
    for (const [key, entry] of entries) if (entry.expires <= now) entries.delete(key);
  }

  async function get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = entries.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;
    const running = pending.get(key);
    if (running) return running;
    // A full cache must not reject a read that the source can still serve.
    if (pending.size >= limit) return load();
    const task = load();
    pending.set(key, task);
    try {
      const value = await task;
      if (sizeOf(value) <= maxBytes) {
        prune();
        if (entries.size >= limit) entries.delete(entries.keys().next().value!);
        entries.set(key, { value, expires: Date.now() + ttlMs });
      }
      return value;
    } finally {
      pending.delete(key);
    }
  }
  return { get, prune };
}
