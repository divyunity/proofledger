const lockChains = new Map<string, Promise<unknown>>();

/**
 * Serializes async operations on the same domain entity (contract, settlement, user)
 * within the Node.js process before hitting external APIs + DB transactions.
 */
export async function withEntityLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = lockChains.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((res) => {
    release = res;
  });
  const chained = prev.then(() => current, () => current);
  lockChains.set(key, chained);

  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (lockChains.get(key) === chained) {
      lockChains.delete(key);
    }
  }
}
