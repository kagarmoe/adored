
type LockCallback = (lock: { name: string }) => Promise<unknown>;
interface LockManagerLike {
  request(name: string, callback: LockCallback): Promise<unknown>;
}

const chains = new Map<string, Promise<void>>();

export function withWebLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = (
    globalThis.navigator as (Navigator & { locks?: LockManagerLike }) | undefined
  )?.locks;
  if (locks?.request) {
    return locks.request(name, () => fn()) as Promise<T>;
  }
  const prev = chains.get(name) ?? Promise.resolve();
  const run = prev.then(fn);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  chains.set(name, settled);
  void settled.then(() => {
    if (chains.get(name) === settled) chains.delete(name);
  });
  return run;
}
