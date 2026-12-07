/** Independent immutable snapshots: a changed key never wakes unrelated subscribers. */
export class KeyedStore<T> {
  private values = new Map<string, { signature: string; value: T }>();
  private listeners = new Map<string, Set<() => void>>();
  constructor(private readonly empty: T) {}
  get = (key: string): T => this.values.get(key)?.value ?? this.empty;
  subscribe = (key: string, listener: () => void) => {
    const group = this.listeners.get(key) ?? new Set<() => void>();
    group.add(listener);
    this.listeners.set(key, group);
    return () => {
      group.delete(listener);
      if (!group.size) this.listeners.delete(key);
    };
  };
  replace<S>(
    items: ReadonlyMap<string, S>,
    signature: (item: S) => string,
    render: (item: S, key: string) => T,
  ) {
    const changed = new Set<string>();
    for (const key of this.values.keys())
      if (!items.has(key)) {
        this.values.delete(key);
        changed.add(key);
      }
    for (const [key, item] of items) {
      const next = signature(item);
      if (this.values.get(key)?.signature === next) continue;
      this.values.set(key, { signature: next, value: render(item, key) });
      changed.add(key);
    }
    // Publish only after replacing the complete batch, so consumers see one coherent state.
    for (const key of changed)
      for (const listener of this.listeners.get(key) ?? []) listener();
  }
  clear() {
    this.replace(
      new Map<string, never>(),
      () => "",
      () => this.empty,
    );
  }
}
