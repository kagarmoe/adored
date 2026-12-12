import { describe, expect, it, vi, beforeEach } from "vitest";


const getSessionApi = vi.fn();
const ensureDevSampleCollection = vi.hoisted(() => vi.fn());
const eqMock = vi.fn();
const mockGetDb = vi.fn();
const userTable = {
  id: "id",
  email: "email",
  name: "name",
  emailVerified: "emailVerified",
};
let selectQueue: Array<Array<{ id: string; email: string; name: string }>> = [];
let createdRows: Array<{ id: string; email: string; name: string }> = [];
const insertValues = vi.fn();

vi.mock("@/lib/auth-server", () => ({
  auth: { api: { getSession: getSessionApi } },
}));

vi.mock("@/lib/dev-sample-bootstrap", () => ({ ensureDevSampleCollection }));
vi.mock("drizzle-orm", () => ({ eq: eqMock }));
vi.mock("@/lib/db/schema", () => ({ user: userTable }));
vi.mock("@/lib/id", () => ({ generateId: () => "user_generated_dev" }));
vi.mock("@/lib/db", () => ({
  getDb: mockGetDb,
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ cookie: "better-auth.session_token=abc" })),
}));

beforeEach(() => {
  getSessionApi.mockReset();
  ensureDevSampleCollection.mockReset();
  eqMock.mockReset();
  insertValues.mockReset();
  mockGetDb.mockReset();
  vi.unstubAllEnvs();
  selectQueue = [];
  createdRows = [];
  mockGetDb.mockReturnValue({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => selectQueue.shift() ?? [],
        }),
      }),
    }),
    insert: () => ({
      values: (values: unknown) => {
        insertValues(values);
        return {
          onConflictDoNothing: () => ({
            returning: async () => createdRows,
          }),
        };
      },
    }),
  });
});

describe("auth façade — getSession()", () => {
  it("maps better-auth's { session, user } onto exactly { user: { id, email, name } }", async () => {
    getSessionApi.mockResolvedValue({
      session: { id: "sess_1", userId: "user_1", token: "t", expiresAt: new Date() },
      user: {
        id: "user_1",
        email: "curator@example.com",
        name: "Ada",
        image: "https://x/y.png",
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });

    const { getSession } = await import("./auth");
    const session = await getSession();

    expect(session).toEqual({
      user: { id: "user_1", email: "curator@example.com", name: "Ada" },
    });
    expect(Object.keys(session!.user!).sort()).toEqual(["email", "id", "name"]);
  });

  it("returns null when better-auth reports no session (unauthenticated)", async () => {
    getSessionApi.mockResolvedValue(null);
    const { getSession } = await import("./auth");
    expect(await getSession()).toBeNull();
  });

  it("does not bypass auth outside NODE_ENV=development", async () => {
    vi.stubEnv("AUTH_BYPASS", "1");
    getSessionApi.mockResolvedValue(null);

    const { getSession, isDevAuthBypassEnabled } = await import("./auth");

    expect(isDevAuthBypassEnabled()).toBe(false);
    expect(await getSession()).toBeNull();
    expect(getSessionApi).toHaveBeenCalledTimes(1);
    expect(mockGetDb).not.toHaveBeenCalled();
  });

  it("returns a real local dev user when the dev auth bypass is enabled", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("AUTH_BYPASS", "1");
    selectQueue = [[]];
    createdRows = [{ id: "user_generated_dev", email: "dev@adored.test", name: "Dev User" }];

    const { getSession, isDevAuthBypassEnabled } = await import("./auth");

    await expect(getSession()).resolves.toEqual({
      user: { id: "user_generated_dev", email: "dev@adored.test", name: "Dev User" },
    });
    expect(isDevAuthBypassEnabled()).toBe(true);
    expect(insertValues).toHaveBeenCalledWith({
      id: "user_generated_dev",
      email: "dev@adored.test",
      name: "Dev User",
      emailVerified: true,
    });
    expect(ensureDevSampleCollection).toHaveBeenCalledWith(
      expect.anything(),
      "user_generated_dev",
    );
    expect(getSessionApi).not.toHaveBeenCalled();
  });

  it("reflects a fresh display-name on each call (name-freshness, no stale cache)", async () => {
    const base = {
      session: { id: "s", userId: "user_1", token: "t", expiresAt: new Date() },
      user: {
        id: "user_1",
        email: "curator@example.com",
        name: "Old Name",
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    };
    getSessionApi.mockResolvedValueOnce(base);
    const { getSession } = await import("./auth");
    expect((await getSession())!.user!.name).toBe("Old Name");

    getSessionApi.mockResolvedValueOnce({ ...base, user: { ...base.user, name: "New Name" } });
    expect((await getSession())!.user!.name).toBe("New Name");
  });
});

describe("auth façade — requireAuth()", () => {
  it("returns the user when authenticated", async () => {
    getSessionApi.mockResolvedValue({
      session: { id: "s", userId: "user_1", token: "t", expiresAt: new Date() },
      user: {
        id: "user_1",
        email: "curator@example.com",
        name: "Ada",
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    const { requireAuth } = await import("./auth");
    await expect(requireAuth()).resolves.toEqual({
      id: "user_1",
      email: "curator@example.com",
      name: "Ada",
    });
  });

  it("throws UnauthorizedError when there is no session", async () => {
    getSessionApi.mockResolvedValue(null);
    const { requireAuth, UnauthorizedError } = await import("./auth");
    await expect(requireAuth()).rejects.toBeInstanceOf(UnauthorizedError);
  });
});
