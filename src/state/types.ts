export interface StateStore {
  snapshot?(): StateStore;
  snapshotKeys?(keys: string[]): Promise<StateStore>;
  has(key: string): Promise<boolean>;
  mark(key: string): Promise<void>;
  prune?(): Promise<void>;
  seenAt?(key: string): Promise<string | undefined>;
}
