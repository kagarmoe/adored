import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";


const getSessionCookie = vi.fn();
vi.mock("better-auth/cookies", () => ({ getSessionCookie }));

async function run(pathname: string) {
  const mod = await import("./proxy");
  const req = new NextRequest(new URL(`https://adored.example.com${pathname}`));
  return mod.default(req);
}

beforeEach(() => {
  vi.resetModules();
  getSessionCookie.mockReset();
});

describe("optimistic auth middleware", () => {
  it("passes an authenticated request through (cookie present)", async () => {
    getSessionCookie.mockReturnValue("some-session-token");
    const res = await run("/collections");
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("redirects an unauthenticated request to /login (no cookie)", async () => {
    getSessionCookie.mockReturnValue(null);
    const res = await run("/collections/col_1/pool");
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
  });

  it("lets the Blob upload-completion callback through without a cookie", async () => {
    getSessionCookie.mockReturnValue(null);
    const res = await run("/api/collections/col_1/pool/upload");
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("does NOT exempt a forged path that merely contains the upload segment", async () => {
    getSessionCookie.mockReturnValue(null);
    const res = await run("/api/collections/col_1/pool/upload/extra");
    expect(res.status).toBe(401);
    expect(res.headers.get("location")).toBeNull();
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
  });
});
