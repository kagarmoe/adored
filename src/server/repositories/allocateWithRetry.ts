export async function allocateWithRetry<T>(
  attempt: () => Promise<T>,
  isRetryableConflict: (error: unknown) => boolean,
  attempts = 5,
): Promise<T> {
  for (let i = 0; i < attempts; i++) {
    try {
      return await attempt();
    } catch (error) {
      if (isRetryableConflict(error) && i < attempts - 1) continue;
      throw error;
    }
  }
  throw new Error("allocateWithRetry: no attempts");
}
