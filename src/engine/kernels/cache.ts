/**
 * Small bounded LRU cache used by the preview kernel runtime.
 * Every eviction (and overwrite / clear) calls the optional disposer so
 * ObjectURLs are revoked and ImageBitmaps are closed deterministically.
 */
export class LruCache<K, V> {
  private readonly map = new Map<K, V>();

  constructor(
    private readonly max: number,
    private readonly dispose?: (value: V, key: K) => void
  ) {}

  get size(): number {
    return this.map.size;
  }

  has(key: K): boolean {
    return this.map.has(key);
  }

  get(key: K): V | undefined {
    const hit = this.map.get(key);
    if (hit === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }

  peek(key: K): V | undefined {
    return this.map.get(key);
  }

  set(key: K, value: V): void {
    const prev = this.map.get(key);
    if (prev !== undefined) {
      this.map.delete(key);
      if (prev !== value && this.dispose) this.dispose(prev, key);
    }
    this.map.set(key, value);
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value as K | undefined;
      if (oldest === undefined) break;
      const evicted = this.map.get(oldest) as V;
      this.map.delete(oldest);
      if (this.dispose) this.dispose(evicted, oldest);
    }
  }

  delete(key: K): void {
    const prev = this.map.get(key);
    if (prev === undefined) return;
    this.map.delete(key);
    if (this.dispose) this.dispose(prev, key);
  }

  clear(): void {
    if (this.dispose) {
      for (const [key, value] of this.map) this.dispose(value, key);
    }
    this.map.clear();
  }

  keys(): K[] {
    return [...this.map.keys()];
  }
}
