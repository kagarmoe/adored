/**
 * Filesystem-exhaustive PAGE-enumeration authorization CI test (purses-6fk).
 *
 * The route enumeration test (route-authz-enumeration.integration.test.ts) walks
 * src/app/api/** only; Server Component PAGES are its blind spot. A new page under
 * src/app/collections/**\/page.tsx that forgets requireCollectionAccess, or fetches
 * before it, ships green. This test is the symmetric backstop for pages.
 *
 * It walks every page.tsx under src/app/collections/** and asserts:
 *
 *   1. CATEGORIZATION EXHAUSTIVENESS — every discovered page is either in the
 *      PUBLIC_PAGES allowlist (with a written rationale) or exercised in the
 *      STRANGER ASSERTION below. An uncategorized page FAILS the test, naming the
 *      gap. A new unguarded page added later → CI red, forcing a decision.
 *
 *   2. STRANGER ASSERTION — for every collection-scoped page, invoke the real page
 *      component's default export as an authenticated STRANGER (a real user who is
 *      NOT a member of owner A's seeded collection) and assert it REDIRECTS
 *      (to /collections or /login) — i.e. no protected data is returned. The page
 *      guard (requireCollectionAccess / requireCollectionOwnerPage) calls Next's
 *      redirect(), which throws to halt rendering BEFORE any protected data query
 *      runs; we assert that throw. A page that renders (returns JSX) instead of
 *      throwing means the guard is missing or runs after a data fetch → FAIL.
 *
 * Why invoke, not full-render: the guard fires in the async function body before
 * any JSX is constructed, so invoking the default export and catching the thrown
 * NEXT_REDIRECT proves the guard bites without needing an RSC render runtime.
 * (The page modules import cleanly under @vitest-environment node — verified.)
 *
 * Mock strategy (mirrors collection-access-page.integration.test.ts):
 *   - `next/navigation`: redirect() throws `NEXT_REDIRECT:${url}` so we can observe
 *     the target without a Next runtime; notFound() throws `NEXT_NOTFOUND`.
 *   - `@/lib/auth`: getSession() returns the stranger's session.
 *   - `@/lib/db`: redirect to getTestDb() — real repos, real Postgres.
 *
 * @vitest-environment node
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedUserRow, seedFullCollection } from "../../../e2e/fixtures/seed";

const { mockGetSession, mockRedirect, mockPermanentRedirect } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockRedirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
  mockPermanentRedirect: vi.fn((url: string) => {
    throw new Error(`NEXT_PERMANENT_REDIRECT:${url}`);
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
  permanentRedirect: mockPermanentRedirect,
  notFound: () => {
    throw new Error("NEXT_NOTFOUND");
  },
}));
vi.mock("@/lib/auth", () => ({ getSession: mockGetSession }));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));


function walkFiles(dir: string, ext: RegExp): string[] {
  const results: string[] = [];
  function recurse(current: string) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) recurse(full);
      else if (entry.isFile() && ext.test(entry.name)) results.push(full);
    }
  }
  recurse(dir);
  return results;
}

/**
 * Derive the normalised page pattern from a page.tsx absolute path.
 * e.g. .../src/app/collections/[id]/items/[itemNumber]/page.tsx
 *   → collections/[param]/items/[param]
 */
function pagePatternFromFile(filePath: string): string {
  const normalised = filePath.replace(/\\/g, "/");
  const marker = "src/app/";
  const idx = normalised.indexOf(marker);
  if (idx === -1) throw new Error(`Cannot derive page pattern from ${filePath}`);
  let segment = normalised.slice(idx + marker.length);
  segment = segment.replace(/\/page\.tsx$/, "");
  segment = segment.replace(/\[[^\]]+\]/g, "[param]");
  return segment;
}

const PUBLIC_PAGES = new Set<string>([
  "collections",

  "collections/new",
]);


interface StrangerPageCase {
  pattern: string;
  importPath: string;
  params: Record<string, string>;
}

function buildStrangerPageCases(collectionId: string): StrangerPageCase[] {
  const N = "1";
  const p = (
    relDir: string,
    params: Record<string, string>,
  ): StrangerPageCase => {
    const importPath = `@/app/${relDir}/page`;
    const pattern = relDir.replace(/\[[^\]]+\]/g, "[param]");
    return { pattern, importPath, params };
  };

  const id = collectionId;
  return [
    p("collections/[id]", { id }),
    p("collections/[id]/edit", { id }),
    p("collections/[id]/items", { id }),
    p("collections/[id]/items/new", { id }),
    p("collections/[id]/items/[itemNumber]", { id, itemNumber: N }),
    p("collections/[id]/items/[itemNumber]/edit", { id, itemNumber: N }),
    p("collections/[id]/items/[itemNumber]/photos", { id, itemNumber: N }),
    p("collections/[id]/members", { id }),
    p("collections/[id]/pool", { id }),
    p("collections/[id]/results", { id }),
    p("collections/[id]/results/[resultNumber]", { id, resultNumber: N }),
    p("collections/[id]/results/[resultNumber]/finalize", { id, resultNumber: N }),
    p("collections/[id]/results/set-aside", { id }),
    p("collections/[id]/sort", { id }),
    p("collections/[id]/sort/new", { id }),
    p("collections/[id]/sort/set-aside", { id }),
    p("collections/[id]/sort/[sessionNumber]", { id, sessionNumber: N }),
    p("collections/[id]/sort/[sessionNumber]/triage", { id, sessionNumber: N }),
    p("collections/[id]/sort/[sessionNumber]/usage", { id, sessionNumber: N }),
    p("collections/[id]/sort/[sessionNumber]/compare", { id, sessionNumber: N }),
  ];
}


const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;


describeDb(
  "page-authz-enumeration: filesystem-exhaustive stranger-redirect backstop (purses-6fk)",
  () => {
    const REPO_ROOT = path.resolve(__dirname, "../../..");
    const COLLECTIONS_DIR = path.join(REPO_ROOT, "src", "app", "collections");

    let collectionId: string;
    let ownerId: string;
    let strangerId: string;

    beforeAll(async () => {
      await resetDb();
      vi.clearAllMocks();

      ownerId = await seedUserRow("page-authz-owner");
      strangerId = await seedUserRow("page-authz-stranger");
      const seeds = await seedFullCollection(ownerId);
      collectionId = seeds.collectionId;

      mockGetSession.mockResolvedValue({ user: { id: strangerId } });
    });

    afterAll(async () => {
      await closeDb();
    });

    it("every discovered collections/** page is categorized (PUBLIC_PAGES or exercised-as-stranger)", () => {
      const discovered = walkFiles(COLLECTIONS_DIR, /^page\.tsx$/).map(
        pagePatternFromFile,
      );
      const strangerPatterns = new Set(
        buildStrangerPageCases("fake").map((c) => c.pattern),
      );

      const uncategorized = discovered.filter(
        (pat) => !PUBLIC_PAGES.has(pat) && !strangerPatterns.has(pat),
      );

      if (uncategorized.length > 0) {
        throw new Error(
          `${uncategorized.length} collections/** page(s) are neither in PUBLIC_PAGES nor exercised as a stranger.\n` +
            `Every page MUST be explicitly categorized — add it to PUBLIC_PAGES (with rationale)\n` +
            `or add a stranger case in buildStrangerPageCases().\n\n` +
            `Uncategorized:\n` +
            uncategorized.map((p) => `  ${p}`).join("\n"),
        );
      }

      const overlap = [...PUBLIC_PAGES].filter((p) => strangerPatterns.has(p));
      expect(
        overlap,
        "A page must not appear in both PUBLIC_PAGES and stranger cases",
      ).toHaveLength(0);

      const discoveredSet = new Set(discovered);
      const phantom = [...strangerPatterns].filter((p) => !discoveredSet.has(p));
      expect(
        phantom,
        "Every stranger case must correspond to a real page.tsx on disk",
      ).toHaveLength(0);

      expect(
        discovered.length,
        "Should discover at least 18 collection pages",
      ).toBeGreaterThanOrEqual(18);
    });

    it("stranger (non-member) is redirected away from every collection-scoped page (no protected render)", async () => {
      const cases = buildStrangerPageCases(collectionId);
      const failures: string[] = [];

      for (const tc of cases) {
        let outcome: string;
        try {
          const mod = (await import( tc.importPath)) as {
            default: (props: { params: Promise<Record<string, string>> }) => Promise<unknown>;
          };
          await mod.default({ params: Promise.resolve(tc.params) });
          outcome = "RESOLVED (returned a render instead of redirecting)";
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (
            msg === "NEXT_REDIRECT:/collections" ||
            msg === "NEXT_REDIRECT:/login"
          ) {
            continue;
          }
          outcome = `threw ${msg}`;
        }
        failures.push(`  ${tc.pattern} — expected redirect to /collections or /login, but ${outcome}`);
      }

      if (failures.length > 0) {
        throw new Error(
          `${failures.length} collection page(s) did NOT redirect a non-member stranger to /collections or /login:\n` +
            failures.join("\n"),
        );
      }

      expect(mockRedirect).toHaveBeenCalled();

      expect(
        cases.length,
        "Should exercise at least 18 stranger page cases",
      ).toBeGreaterThanOrEqual(18);
    });

    it("edit/photos redirect a member to the panel; a non-numeric number goes home", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const home = `/collections/slug-${collectionId}`;
      const outcome = async (page: "edit" | "photos", itemNumber: string) => {
        const mod = (await import( `@/app/collections/[id]/items/[itemNumber]/${page}/page`)) as {
          default: (p: { params: Promise<Record<string, string>> }) => Promise<unknown>;
        };
        return mod.default({ params: Promise.resolve({ id: collectionId, itemNumber }) }).catch((e: Error) => e.message);
      };
      try {
        expect(await outcome("edit", "1")).toBe(`NEXT_PERMANENT_REDIRECT:${home}/items/1`);
        expect(await outcome("photos", "1")).toBe(`NEXT_PERMANENT_REDIRECT:${home}/items/1`);
        expect(await outcome("edit", "../x")).toBe(`NEXT_PERMANENT_REDIRECT:${home}`);
        expect(await outcome("photos", "1?x")).toBe(`NEXT_PERMANENT_REDIRECT:${home}`);
      } finally {
        mockGetSession.mockResolvedValue({ user: { id: strangerId } });
      }
    });

    it("retired sort and results pages send a member on (Sort screen or the Ranking)", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const base = `/collections/slug-${collectionId}`;
      const outcome = async (page: string) => {
        const mod = (await import( `@/app/collections/[id]/${page}/page`)) as {
          default: (p: { params: Promise<Record<string, string>> }) => Promise<unknown>;
        };
        return mod
          .default({ params: Promise.resolve({ id: collectionId, sessionNumber: "1", resultNumber: "1" }) })
          .catch((e: Error) => e.message);
      };
      try {
        for (const page of ["sort/new", "sort/[sessionNumber]", "sort/[sessionNumber]/triage", "sort/[sessionNumber]/usage", "sort/[sessionNumber]/compare"]) {
          expect(await outcome(page), page).toBe(`NEXT_PERMANENT_REDIRECT:${base}/sort`);
        }
        expect(await outcome("sort/set-aside")).toBe(`NEXT_PERMANENT_REDIRECT:${base}/results`);
        expect(await outcome("results/set-aside")).toBe(`NEXT_PERMANENT_REDIRECT:${base}/results`);
        expect(await outcome("results/[resultNumber]/finalize")).toBe(`NEXT_PERMANENT_REDIRECT:${base}/results`);
      } finally {
        mockGetSession.mockResolvedValue({ user: { id: strangerId } });
      }
    });

    it("the retired items list sends a member home through the guard, with its allow-listed params", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const home = `/collections/slug-${collectionId}`;
      const mod = (await import("@/app/collections/[id]/items/page")) as {
        default: (p: {
          params: Promise<{ id: string }>;
          searchParams?: Promise<Record<string, string | string[]>>;
        }) => Promise<unknown>;
      };
      try {
        const out = await mod
          .default({
            params: Promise.resolve({ id: collectionId }),
            searchParams: Promise.resolve({ status: "archived", q: "tote", removed: "itm_1", utm: "x" }),
          })
          .catch((e: Error) => e.message);
        expect(out).toBe(`NEXT_PERMANENT_REDIRECT:${home}?status=archived&q=tote&removed=itm_1`);
      } finally {
        mockGetSession.mockResolvedValue({ user: { id: strangerId } });
      }
    });
  },
);
