/**
 * Filesystem-exhaustive route-enumeration authorization CI test (purses-o03).
 *
 * Walks every route.ts under src/app/api/**, derives the URL pattern and exported
 * HTTP methods, then asserts:
 *
 *   1. CATEGORIZATION EXHAUSTIVENESS — every discovered route+method is either in
 *      the PUBLIC_OR_SELF allowlist or exercised in the STRANGER ASSERTION below.
 *      An uncategorized route FAILS the test, naming the gap. A new unguarded route
 *      added later → CI red.
 *
 *   2. STRANGER ASSERTION — for every collection-scoped and curator-private
 *      route+method, invokes the real handler as a stranger (authenticated user S
 *      who is NOT a member of owner A's collection) and asserts status ∈ {403, 404}.
 *      Never 200, never a 2xx, never a 5xx (a 500 is a finding: authz must resolve
 *      to 403/404 before any error can occur).
 *
 * Mock strategy:
 *   - `@/lib/auth`: replace with mockAuth(mockGetSession) — standard pattern.
 *   - `@/lib/db`: redirect to getTestDb() — standard pattern.
 *   - `@vercel/blob` + `@vercel/blob/client`: the pool/upload route uses
 *     handleUpload whose onBeforeGenerateToken callback is where authz fires;
 *     the client library's handleUpload mock bypasses that callback entirely, so
 *     the authz gate is unreachable via this test harness. pool/upload is added
 *     to PUBLIC_OR_SELF (documented below) and its authz is tested in
 *     pool-routes.integration.test.ts.
 *
 * @vitest-environment node
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { NextRequest } from "next/server";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import {
  seedUserRow,
  seedFullCollection,
} from "../../../e2e/fixtures/seed";
import { mockAuth } from "../../../e2e/fixtures/mock-auth";


const { mockGetSession } = vi.hoisted(() => ({ mockGetSession: vi.fn() }));

vi.mock("@/lib/auth", () => mockAuth(mockGetSession));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

vi.mock("@vercel/blob", () => ({
  put: vi.fn().mockResolvedValue({ url: "https://blob.example/mock.jpg" }),
  del: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@vercel/blob/client", () => ({
  handleUpload: vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ type: "blob.upload-completed" }), { status: 200 }),
  ),
}));


function walkFiles(dir: string, ext: RegExp): string[] {
  const results: string[] = [];
  function recurse(current: string) {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) recurse(full);
      else if (entry.isFile() && ext.test(entry.name)) results.push(full);
    }
  }
  recurse(dir);
  return results;
}

/**
 * Derive the normalised URL pattern from a route.ts absolute file path.
 * e.g. .../src/app/api/collections/[id]/items/route.ts → /api/collections/[param]/items
 */
function routePatternFromFile(filePath: string): string {
  const normalised = filePath.replace(/\\/g, "/");
  const marker = "src/app/";
  const idx = normalised.indexOf(marker);
  if (idx === -1) throw new Error(`Cannot derive route pattern from ${filePath}`);
  let segment = normalised.slice(idx + marker.length);
  segment = segment.replace(/\/route\.ts$/, "");
  segment = segment.replace(/\[[^\]]+\]/g, "[param]");
  return "/" + segment;
}

/**
 * Extract exported HTTP method names from a route.ts source.
 * Handles `export async function GET(...)`, `export const GET = ...`,
 * `export { handler as GET }` and `export const { GET, POST } = ...`. Any other
 * form is caught by the zero-method backstop in discoverAllRoutes (purses-2eoy):
 * a route whose methods this regex cannot see would silently escape the
 * exhaustiveness + stranger checks — as /api/auth/[...all] in fact did.
 */
function methodsFromRoute(src: string): string[] {
  const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
  const methods = new Set<string>();

  const fnRe =
    /export\s+(?:(?:async\s+)?function\s+|const\s+)(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g;
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(src)) !== null) methods.add(m[1]);

  const reExportRe = /export\s*(?:const\s*)?\{([^}]+)\}/g;
  while ((m = reExportRe.exec(src)) !== null) {
    const inner = m[1];
    const aliasRe = /\bas\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g;
    let a: RegExpExecArray | null;
    while ((a = aliasRe.exec(inner)) !== null) methods.add(a[1]);
    for (const method of HTTP_METHODS) {
      const directRe = new RegExp(`(?:^|[,{\\s])${method}(?:[,}\\s]|$)`);
      if (directRe.test(inner) && !inner.includes(`as ${method}`)) methods.add(method);
    }
  }

  return Array.from(methods);
}

interface RouteEntry {
  file: string;
  pattern: string;
  method: string;
  key: string;
}

function discoverAllRoutes(repoRoot: string): RouteEntry[] {
  const apiDir = path.join(repoRoot, "src", "app", "api");
  const routeFiles = walkFiles(apiDir, /^route\.ts$/);
  const entries: RouteEntry[] = [];
  for (const abs of routeFiles) {
    const src = fs.readFileSync(abs, "utf-8");
    const pattern = routePatternFromFile(abs);
    const methods = methodsFromRoute(src);
    if (methods.length === 0) {
      throw new Error(
        `route file exports no recognized HTTP method — methodsFromRoute needs updating: ${abs}`,
      );
    }
    for (const method of methods) {
      entries.push({ file: abs, pattern, method, key: `${method} ${pattern}` });
    }
  }
  return entries;
}


const PUBLIC_OR_SELF_KEYS = new Set<string>([
  "GET /api/auth/[param]",
  "POST /api/auth/[param]",

  "GET /api/invitations/accept",
  "POST /api/invitations/accept",

  "GET /api/shared-results/[param]",
  "GET /api/shared-results/[param]/photos/[param]",

  "GET /api/users/me",
  "PATCH /api/users/me",
  "DELETE /api/users/me",

  "GET /api/collections",
  "POST /api/collections",

  "POST /api/collections/[param]/pool/upload",
]);


interface StrangerCase {
  key: string;
  file: string;
  method: string;
  urlPath: string;
  params: Record<string, string>;
  body?: unknown;
  searchParams?: Record<string, string>;
}

function buildStrangerCases(
  repoRoot: string,
  ids: {
    collectionId: string;
    itemAId: string;
    itemBId: string;
    membershipId: string;
    sessionId: string;
    sortResultId: string;
    resultItemId: string;
    shareId: string;
    invitationId: string;
  },
): StrangerCase[] {
  const base = path.join(repoRoot, "src", "app", "api");

  function c(
    relFile: string,
    method: string,
    urlPath: string,
    params: Record<string, string>,
    body?: unknown,
    searchParams?: Record<string, string>,
  ): StrangerCase {
    const file = path.join(base, relFile);
    const pattern = routePatternFromFile(file);
    return { key: `${method} ${pattern}`, file, method, urlPath, params, body, searchParams };
  }

  const {
    collectionId,
    itemAId,
    itemBId,
    membershipId,
    sessionId,
    sortResultId,
    resultItemId,
    shareId,
    invitationId,
  } = ids;


  return [
    c("collections/[id]/route.ts", "GET",
      `/api/collections/${collectionId}`,
      { id: collectionId }),
    c("collections/[id]/route.ts", "PATCH",
      `/api/collections/${collectionId}`,
      { id: collectionId },
      { name: "stranger rename" }),
    c("collections/[id]/route.ts", "DELETE",
      `/api/collections/${collectionId}`,
      { id: collectionId }),

    c("collections/[id]/archive/route.ts", "POST",
      `/api/collections/${collectionId}/archive`,
      { id: collectionId }),
    c("collections/[id]/restore/route.ts", "POST",
      `/api/collections/${collectionId}/restore`,
      { id: collectionId }),

    c("collections/[id]/purge/route.ts", "POST",
      `/api/collections/${collectionId}/purge`,
      { id: collectionId },
      { confirm: "My Beloved Bags" }),

    c("collections/[id]/audit/route.ts", "GET",
      `/api/collections/${collectionId}/audit`,
      { id: collectionId }),

    c("collections/[id]/members/route.ts", "GET",
      `/api/collections/${collectionId}/members`,
      { id: collectionId }),
    c("collections/[id]/members/route.ts", "POST",
      `/api/collections/${collectionId}/members`,
      { id: collectionId },
      { email: "new-member@adored.test" }),

    c("collections/[id]/members/[mid]/route.ts", "GET",
      `/api/collections/${collectionId}/members/${membershipId}`,
      { id: collectionId, mid: membershipId }),
    c("collections/[id]/members/[mid]/route.ts", "DELETE",
      `/api/collections/${collectionId}/members/${membershipId}`,
      { id: collectionId, mid: membershipId }),

    c("collections/[id]/invitations/route.ts", "GET",
      `/api/collections/${collectionId}/invitations`,
      { id: collectionId }),
    c("collections/[id]/invitations/route.ts", "POST",
      `/api/collections/${collectionId}/invitations`,
      { id: collectionId },
      { email: "invite@adored.test" }),

    c("collections/[id]/items/route.ts", "GET",
      `/api/collections/${collectionId}/items`,
      { id: collectionId }),
    c("collections/[id]/items/route.ts", "POST",
      `/api/collections/${collectionId}/items`,
      { id: collectionId },
      { name: "Stranger item" }),

    c("collections/[id]/items/[itemId]/route.ts", "PATCH",
      `/api/collections/${collectionId}/items/${itemAId}`,
      { id: collectionId, itemId: itemAId },
      { name: "Stranger edit" }),

    c("collections/[id]/items/[itemId]/photos/route.ts", "POST",
      `/api/collections/${collectionId}/items/${itemAId}/photos`,
      { id: collectionId, itemId: itemAId }),

    c("collections/[id]/items/[itemId]/photos/[photoId]/route.ts", "GET",
      `/api/collections/${collectionId}/items/${itemAId}/photos/nonexistent-photo-id`,
      { id: collectionId, itemId: itemAId, photoId: "nonexistent-photo-id" }),
    c("collections/[id]/items/[itemId]/photos/[photoId]/route.ts", "PATCH",
      `/api/collections/${collectionId}/items/${itemAId}/photos/nonexistent-photo-id`,
      { id: collectionId, itemId: itemAId, photoId: "nonexistent-photo-id" },
      { rotation: 90 }),
    c("collections/[id]/items/[itemId]/photos/[photoId]/route.ts", "DELETE",
      `/api/collections/${collectionId}/items/${itemAId}/photos/nonexistent-photo-id`,
      { id: collectionId, itemId: itemAId, photoId: "nonexistent-photo-id" }),

    c("collections/[id]/items/[itemId]/photos/[photoId]/set-hero/route.ts", "POST",
      `/api/collections/${collectionId}/items/${itemAId}/photos/nonexistent-photo-id/set-hero`,
      { id: collectionId, itemId: itemAId, photoId: "nonexistent-photo-id" }),

    c("collections/[id]/items/[itemId]/photos/[photoId]/file/route.ts", "GET",
      `/api/collections/${collectionId}/items/${itemAId}/photos/nonexistent-photo-id/file`,
      { id: collectionId, itemId: itemAId, photoId: "nonexistent-photo-id" }),
    c("photo-files/[photoId]/route.ts", "GET",
      `/api/photo-files/nonexistent-photo-id`,
      { photoId: "nonexistent-photo-id" },
      undefined,
      { collectionId, itemId: itemAId }),

    c("collections/[id]/pool/group/route.ts", "POST",
      `/api/collections/${collectionId}/pool/group`,
      { id: collectionId },
      { photoIds: [] }),

    c("collections/[id]/pool/photos/route.ts", "GET",
      `/api/collections/${collectionId}/pool/photos`,
      { id: collectionId }),

    c("collections/[id]/pool/photos/[photoId]/file/route.ts", "GET",
      `/api/collections/${collectionId}/pool/photos/nonexistent-pool-photo/file`,
      { id: collectionId, photoId: "nonexistent-pool-photo" }),

    c("collections/[id]/photos/reassign/route.ts", "POST",
      `/api/collections/${collectionId}/photos/reassign`,
      { id: collectionId },
      { photoIds: [], destination: { type: "pool" } }),

    c("collections/[id]/dispositions/route.ts", "GET",
      `/api/collections/${collectionId}/dispositions`,
      { id: collectionId }),
    c("collections/[id]/dispositions/route.ts", "POST",
      `/api/collections/${collectionId}/dispositions`,
      { id: collectionId },
      { itemId: itemAId, disposition: "deferred" }),
    c("collections/[id]/dispositions/[itemId]/route.ts", "DELETE",
      `/api/collections/${collectionId}/dispositions/${itemAId}`,
      { id: collectionId, itemId: itemAId }),

    c("collections/[id]/ranking/pins/[itemId]/route.ts", "PUT",
      `/api/collections/${collectionId}/ranking/pins/${itemAId}`,
      { id: collectionId, itemId: itemAId },
      { position: 1 }),
    c("collections/[id]/ranking/pins/[itemId]/route.ts", "DELETE",
      `/api/collections/${collectionId}/ranking/pins/${itemAId}`,
      { id: collectionId, itemId: itemAId }),
    c("collections/[id]/ranking/save/route.ts", "POST",
      `/api/collections/${collectionId}/ranking/save`,
      { id: collectionId },
      { name: "Stranger", saveKey: "01j00000000000000000000000" }),

    c("collections/[id]/preferences/items/route.ts", "GET",
      `/api/collections/${collectionId}/preferences/items`,
      { id: collectionId }),

    c("collections/[id]/preferences/recalculate/route.ts", "POST",
      `/api/collections/${collectionId}/preferences/recalculate`,
      { id: collectionId }),

    c("items/route.ts", "POST",
      `/api/items`,
      {},
      { name: "stranger item" },
      { collectionId }),

    c("items/[id]/route.ts", "GET",
      `/api/items/${itemAId}`,
      { id: itemAId }),
    c("items/[id]/route.ts", "PATCH",
      `/api/items/${itemAId}`,
      { id: itemAId },
      { name: "stranger patch" }),
    c("items/[id]/route.ts", "DELETE",
      `/api/items/${itemAId}`,
      { id: itemAId }),

    c("items/[id]/restore/route.ts", "POST",
      `/api/items/${itemBId}/restore`,
      { id: itemBId }),

    c("items/[id]/purge/route.ts", "POST",
      `/api/items/${itemAId}/purge`,
      { id: itemAId },
      { confirm: "PURGE" }),

    c("items/[id]/remove-from-sorts/route.ts", "POST",
      `/api/items/${itemAId}/remove-from-sorts`,
      { id: itemAId }),

    c("invitations/[id]/route.ts", "GET",
      `/api/invitations/${invitationId}`,
      { id: invitationId }),
    c("invitations/[id]/route.ts", "PATCH",
      `/api/invitations/${invitationId}`,
      { id: invitationId },
      { status: "revoked" }),
    c("invitations/[id]/route.ts", "DELETE",
      `/api/invitations/${invitationId}`,
      { id: invitationId }),

    c("invitations/[id]/resend/route.ts", "POST",
      `/api/invitations/${invitationId}/resend`,
      { id: invitationId }),

    c("sessions/route.ts", "POST",
      `/api/sessions`,
      {},
      { collectionId, goal: "stranger goal" }),

    c("sessions/[id]/route.ts", "GET",
      `/api/sessions/${sessionId}`,
      { id: sessionId }),
    c("sessions/[id]/route.ts", "PATCH",
      `/api/sessions/${sessionId}`,
      { id: sessionId },
      { goal: "stranger update" }),
    c("sessions/[id]/route.ts", "DELETE",
      `/api/sessions/${sessionId}`,
      { id: sessionId }),

    c("sessions/[id]/restore/route.ts", "POST",
      `/api/sessions/${sessionId}/restore`,
      { id: sessionId }),

    c("sessions/[id]/decisions/route.ts", "POST",
      `/api/sessions/${sessionId}/decisions`,
      { id: sessionId },
      { type: "triage", decision: { itemId: itemAId, result: "top" } }),

    c("sessions/[id]/decisions/batch/route.ts", "POST",
      `/api/sessions/${sessionId}/decisions/batch`,
      { id: sessionId },
      { decisions: [{ type: "triage", decision: { itemId: itemAId, result: "top" },
                      clientKey: "0123456789abcdefghjkmnpqrs" }] }),

    c("sort-results/route.ts", "POST",
      `/api/sort-results`,
      {},
      { collectionId, name: "Stranger result" }),

    c("sort-results/[id]/route.ts", "GET",
      `/api/sort-results/${sortResultId}`,
      { id: sortResultId }),
    c("sort-results/[id]/route.ts", "DELETE",
      `/api/sort-results/${sortResultId}`,
      { id: sortResultId }),

    c("sort-results/[id]/finalize/route.ts", "POST",
      `/api/sort-results/${sortResultId}/finalize`,
      { id: sortResultId }),

    c("sort-results/[id]/supersede/route.ts", "POST",
      `/api/sort-results/${sortResultId}/supersede`,
      { id: sortResultId }),

    c("sort-results/[id]/items/[rid]/route.ts", "GET",
      `/api/sort-results/${sortResultId}/items/${resultItemId}`,
      { id: sortResultId, rid: resultItemId }),

    c("sort-results/[id]/shares/route.ts", "GET",
      `/api/sort-results/${sortResultId}/shares`,
      { id: sortResultId }),
    c("sort-results/[id]/shares/route.ts", "POST",
      `/api/sort-results/${sortResultId}/shares`,
      { id: sortResultId },
      { label: "stranger share" }),

    c("sort-results/[id]/shares/[sid]/route.ts", "GET",
      `/api/sort-results/${sortResultId}/shares/${shareId}`,
      { id: sortResultId, sid: shareId }),
    c("sort-results/[id]/shares/[sid]/route.ts", "PATCH",
      `/api/sort-results/${sortResultId}/shares/${shareId}`,
      { id: sortResultId, sid: shareId },
      { label: "v2" }),
    c("sort-results/[id]/shares/[sid]/route.ts", "DELETE",
      `/api/sort-results/${sortResultId}/shares/${shareId}`,
      { id: sortResultId, sid: shareId }),
  ];
}


async function importHandler(
  repoRoot: string,
  absoluteFile: string,
  method: string,
): Promise<(req: NextRequest, ctx?: { params: Promise<Record<string, string>> }) => Promise<Response>> {
  const rel = path.relative(repoRoot, absoluteFile).replace(/\\/g, "/");
  const atAlias = rel.startsWith("src/") ? "@/" + rel.slice("src/".length) : rel;
  const mod = await import( atAlias) as Record<string, unknown>;
  const fn = mod[method];
  if (typeof fn !== "function") {
    throw new Error(`No export named "${method}" in ${absoluteFile}`);
  }
  return fn as (req: NextRequest, ctx?: { params: Promise<Record<string, string>> }) => Promise<Response>;
}


function makeReq(
  method: string,
  urlPath: string,
  body?: unknown,
  searchParams?: Record<string, string>,
): NextRequest {
  let url = `http://localhost${urlPath}`;
  if (searchParams && Object.keys(searchParams).length > 0) {
    url += `?${new URLSearchParams(searchParams).toString()}`;
  }
  const headers: Record<string, string> = {};
  let bodyStr: string | undefined;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    bodyStr = JSON.stringify(body);
  }
  return new NextRequest(url, { method, headers, body: bodyStr });
}


const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;


describeDb(
  "route-authz-enumeration: filesystem-exhaustive stranger-403/404 backstop (purses-o03)",
  () => {
    const REPO_ROOT = path.resolve(__dirname, "../../..");

    let ids: Parameters<typeof buildStrangerCases>[1];

    beforeAll(async () => {
      await resetDb();
      vi.clearAllMocks();

      const ownerId = await seedUserRow("authz-enum-owner");

      const strangerId = await seedUserRow("authz-enum-stranger");

      const seeds = await seedFullCollection(ownerId);
      const { db } = getTestDb();
      const { sql } = await import("drizzle-orm");

      const [resultRow] = await db.execute<{ id: string }>(
        sql`SELECT id FROM sort_results WHERE collection_id = ${seeds.collectionId} AND status = 'draft' LIMIT 1`,
      );
      if (!resultRow) throw new Error("seedFullCollection must create a draft sort result");

      const [shareRow] = await db.execute<{ id: string }>(
        sql`SELECT id FROM sort_result_shares LIMIT 1`,
      );
      if (!shareRow) throw new Error("seedFullCollection must create a sort result share");

      const [resultItemRow] = await db.execute<{ id: string }>(
        sql`SELECT id FROM sort_result_items WHERE sort_result_id = ${resultRow.id} LIMIT 1`,
      );
      if (!resultItemRow) throw new Error("seedFullCollection must create a sort result item on the draft");

      const [invitationRow] = await db.execute<{ id: string }>(
        sql`SELECT id FROM invitations WHERE collection_id = ${seeds.collectionId} LIMIT 1`,
      );
      if (!invitationRow) throw new Error("seedFullCollection must create an invitation");

      const [membershipRow] = await db.execute<{ id: string }>(
        sql`SELECT id FROM memberships WHERE user_id = ${seeds.memberId} AND collection_id = ${seeds.collectionId} LIMIT 1`,
      );
      if (!membershipRow) throw new Error("seedFullCollection must create a curator membership row");

      ids = {
        collectionId: seeds.collectionId,
        itemAId: seeds.itemAId,
        itemBId: seeds.itemBId,
        membershipId: membershipRow.id,
        sessionId: seeds.sessionId,
        sortResultId: resultRow.id,
        resultItemId: resultItemRow.id,
        shareId: shareRow.id,
        invitationId: invitationRow.id,
      };

      mockGetSession.mockResolvedValue({ user: { id: strangerId } });
    });

    afterAll(async () => {
      await closeDb();
    });


    it("every discovered route+method is categorized (PUBLIC_OR_SELF or exercised-as-stranger)", () => {
      const discovered = discoverAllRoutes(REPO_ROOT);
      const fakeIds = {
        collectionId: "fake", itemAId: "fake", itemBId: "fake", membershipId: "fake",
        sessionId: "fake", sortResultId: "fake", resultItemId: "fake",
        shareId: "fake", invitationId: "fake",
      };
      const strangerKeys = new Set(buildStrangerCases(REPO_ROOT, fakeIds).map((c) => c.key));

      const uncategorized: string[] = [];
      for (const r of discovered) {
        if (!PUBLIC_OR_SELF_KEYS.has(r.key) && !strangerKeys.has(r.key)) {
          uncategorized.push(`  ${r.key}  (${r.file})`);
        }
      }

      if (uncategorized.length > 0) {
        throw new Error(
          `${uncategorized.length} route+method(s) are neither in PUBLIC_OR_SELF nor exercised as a stranger.\n` +
            `Every route MUST be explicitly categorized — add it to PUBLIC_OR_SELF_KEYS (with rationale)\n` +
            `or add a stranger case in buildStrangerCases().\n\n` +
            `Uncategorized:\n` + uncategorized.join("\n"),
        );
      }

      const overlap = [...PUBLIC_OR_SELF_KEYS].filter((k) => strangerKeys.has(k));
      expect(overlap, "A key must not appear in both PUBLIC_OR_SELF and stranger cases").toHaveLength(0);

      expect(discovered.length, "Should discover at least 40 route+method entries").toBeGreaterThanOrEqual(40);
    });


    it("stranger (non-member) gets 403 or 404 on every collection-scoped and curator-private route", async () => {
      const cases = buildStrangerCases(REPO_ROOT, ids);
      const failures: string[] = [];

      for (const tc of cases) {
        let res: Response;
        try {
          const handler = await importHandler(REPO_ROOT, tc.file, tc.method);
          const req = makeReq(tc.method, tc.urlPath, tc.body, tc.searchParams);
          res = await handler(req, { params: Promise.resolve(tc.params) });
        } catch (err) {
          failures.push(
            `  ${tc.key}  [${tc.urlPath}] — handler threw instead of returning a response: ${err}`,
          );
          continue;
        }

        if (res.status !== 403 && res.status !== 404) {
          failures.push(
            `  ${tc.key}  [${tc.urlPath}] — expected 403 or 404, got HTTP ${res.status}`,
          );
        }
      }

      if (failures.length > 0) {
        throw new Error(
          `${failures.length} route+method(s) did NOT return 403/404 for a non-member stranger:\n` +
            failures.join("\n"),
        );
      }

      expect(cases.length, "Should exercise at least 50 stranger cases").toBeGreaterThanOrEqual(50);
    });
  },
);
