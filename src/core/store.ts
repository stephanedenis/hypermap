export type StateListener = (key: string, value: unknown, state: Readonly<Record<string, unknown>>) => void;

/** Petit magasin réactif synchrone : les plugins et l'interface partagent le même état. */
export class Store<T extends Record<string, any>> {
  private state: T;
  private listeners = new Set<StateListener>();

  constructor(initial: T) {
    this.state = { ...initial };
  }

  get<K extends keyof T & string>(key: K): T[K] {
    return this.state[key];
  }

  all(): Readonly<T> {
    return this.state;
  }

  set<K extends keyof T & string>(key: K, value: T[K]): void {
    if (Object.is(this.state[key], value)) return;
    this.state = { ...this.state, [key]: value };
    for (const listener of this.listeners) listener(key, value, this.state);
  }

  toggle(key: keyof T & string): void {
    this.set(key, !this.state[key] as T[typeof key]);
  }

  update(patch: Partial<T>): void {
    for (const key of Object.keys(patch) as Array<keyof T & string>) this.set(key, patch[key] as T[typeof key]);
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeKey(key: string, listener: (value: unknown) => void): () => void {
    return this.subscribe((changed) => { if (changed === key) listener(this.state[key]); });
  }
}
