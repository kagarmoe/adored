import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPost = vi.hoisted(() => vi.fn());

vi.mock("better-auth/next-js", () => ({
  toNextJsHandler: () => ({
    GET: vi.fn(),
    POST: mockPost,
  }),
}));

vi.mock("@/lib/auth-server", () => ({
  auth: {},
}));

import { POST } from "./route";

describe("auth route Clear-Site-Data", () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  it("sets Clear-Site-Data cache header on successful sign-out", async () => {
    mockPost.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    const res = await POST(new Request("http://localhost:3000/api/auth/sign-out", { method: "POST" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Clear-Site-Data")).toBe('"cache"');
  });

  it("does not set Clear-Site-Data on other auth POST routes", async () => {
    mockPost.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const res = await POST(new Request("http://localhost:3000/api/auth/sign-in/social", { method: "POST" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Clear-Site-Data")).toBeNull();
  });
});
