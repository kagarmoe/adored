import { describe, it, expect, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { isRequestAuthorized } from "./middleware-auth";
import proxy, { config } from "@/proxy";

afterEach(() => {
  vi.unstubAllEnvs();
});

const matcherToRegExp = (pattern: string) =>
  new RegExp("^" + pattern + "$");

describe("middleware authorization predicate", () => {
  it("allows the Blob upload-completion callback through without a session", () => {
    expect(
      isRequestAuthorized("/api/collections/col_123/pool/upload", false),
    ).toBe(true);
  });

  it("still requires a session for other protected routes", () => {
    expect(isRequestAuthorized("/api/collections/col_123/items", false)).toBe(false);
    expect(isRequestAuthorized("/collections/col_123/pool", false)).toBe(false);
    expect(
      isRequestAuthorized("/api/collections/col_123/pool/photos/photo_1/file", false),
    ).toBe(false);
  });

  it("allows authenticated users through normally", () => {
    expect(isRequestAuthorized("/collections/col_123/pool", true)).toBe(true);
    expect(isRequestAuthorized("/api/collections/col_123/items", true)).toBe(true);
  });

  it("does not allow a forged path that merely contains the upload segment", () => {
    expect(
      isRequestAuthorized("/api/collections/col_123/pool/upload/extra", false),
    ).toBe(false);
    expect(
      isRequestAuthorized("/evil/api/collections/col_123/pool/upload", false),
    ).toBe(false);
  });
});

describe("dev auth bypass", () => {
  it("lets npm-run-dev protected routes through without a session cookie", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("AUTH_BYPASS", "1");

    const response = proxy(new NextRequest("http://localhost/collections"));

    expect(response.headers.get("x-middleware-next")).toBe("1");
  });
});

describe("public-path matcher (which routes invoke the auth middleware)", () => {
  const pattern = config.matcher[0];
  const re = matcherToRegExp(pattern);
  const isPublic = (pathname: string) => !re.test(pathname);

  it("treats the legacy /tutorial redirect as public (no login redirect)", () => {
    expect(isPublic("/tutorial")).toBe(true);
  });

  it("treats the public tutorials area as public (no login redirect)", () => {
    expect(isPublic("/tutorials")).toBe(true);
    expect(isPublic("/tutorials/sort")).toBe(true);
    expect(isPublic("/tutorials/collection")).toBe(true);
  });

  it("treats onboarding sample images as public assets", () => {
    expect(isPublic("/onboarding/red-garden-clippers.webp")).toBe(true);
    expect(isPublic("/onboarding/charcoal-knit-cardigan.webp")).toBe(true);
  });

  it("treats shared result links as public — the share promises 'no account, no signing in'", () => {
    expect(isPublic("/shared-results/tok_abc123")).toBe(true);
  });

  it("treats the token-scoped shared photo route as public (purses-21x5.1) — the img tag carries no session cookie", () => {
    expect(isPublic("/api/shared-results/tok_abc123/photos/photo_1")).toBe(true);
    expect(isPublic("/api/shared-results/tok_abc123")).toBe(true);
  });

  it("treats the invitation accept page and its GET preview as public — the token is the read capability", () => {
    expect(isPublic("/invitations/tok_1")).toBe(true);
    expect(isPublic("/api/invitations/accept")).toBe(true);
  });

  it("does not open other protected app routes", () => {
    expect(isPublic("/collections")).toBe(false);
    expect(isPublic("/collections/col_123/pool")).toBe(false);
    expect(isPublic("/profile")).toBe(false);
    expect(isPublic("/sessions/sess_1")).toBe(false);
    expect(isPublic("/tutorial-ish")).toBe(false);
    expect(isPublic("/onboarding-assets")).toBe(false);
    expect(isPublic("/shared-resultsish")).toBe(false);
    expect(isPublic("/shared/abc")).toBe(false);
    expect(isPublic("/invitationsish")).toBe(false);
    expect(isPublic("/api/shared-resultsish")).toBe(false);
  });

  it("still excludes the pre-existing public paths", () => {
    expect(isPublic("/login")).toBe(true);
    expect(isPublic("/signup")).toBe(true);
  });
});

describe("login redirect", () => {
  it("carries the original path as callbackUrl so sign-in returns there", () => {
    const response = proxy(new NextRequest("http://localhost/collections/col_1"));
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("callbackUrl")).toBe("/collections/col_1");
  });
});
