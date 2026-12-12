import { vi } from "vitest";

export class UnauthorizedError extends Error {
  constructor(message = "Unauthorized") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export function mockAuth(getSession = vi.fn()) {
  const requireAuth = async () => {
    const s = await getSession();
    if (!s?.user) throw new UnauthorizedError();
    return s.user;
  };
  return { getSession, requireAuth, UnauthorizedError };
}
