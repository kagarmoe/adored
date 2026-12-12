import { test, expect, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { seedBaseline, seedJourneyScenario, seedSortScenario } from "./fixtures/seed";
import { getTestDb } from "./fixtures/db";
import { sessionsTable, sortResultsTable } from "@/lib/db/schema";

const FIXTURE = "e2e/fixtures/sample-images/labeled/sort-images.webp";

const landed = (page: Page, method: string, path: RegExp) =>
  page.waitForResponse((r) => r.request().method() === method && path.test(new URL(r.url()).pathname) && r.ok());

test.describe("sort journey", () => {
  let slug: string;
  let collectionId: string;

  test.beforeAll(async () => {
    const ownerId = await seedBaseline();
    ({ slug, collectionId } = await seedJourneyScenario(ownerId, 5));
  });

  test.beforeEach(async ({ page }) => {
    await page.route("**/api/photo-files/**", (route) => route.fulfill({ path: FIXTURE, contentType: "image/webp" }));
  });

  test("start, feelings, pairs, ranking, save and share, open the link", async ({ page, browser }) => {
    test.setTimeout(120_000);
    const home = `/collections/${slug}`;
    await page.goto(home);
    await expect(page).toHaveURL((u) => u.pathname === home);
    await page.getByRole("button", { name: "Keep sorting" }).click();
    await page.waitForURL((u) => u.pathname === `${home}/sort`);

    const piece = page.locator("main h3").first();
    const names: string[] = [];
    const answer = async (control: string | RegExp) => {
      await expect(page.getByRole("heading", { name: "How do you feel about this one?" })).toBeVisible();
      names.push(await piece.innerText());
      const name = typeof control === "string" ? { name: control, exact: true } : { name: control };
      await page.getByRole("button", name).click();
    };
    await answer("Love");
    await page.getByRole("button", { name: "Undo: Love" }).click();
    await expect(piece).toHaveText(names.pop() as string);
    await answer("Love");
    await answer("Like");
    await answer(/^Not yet/);
    await answer(/^Not mine/);
    await answer("Love");
    await expect(page.getByText("Ready when you are.", { exact: true })).toBeVisible();
    await expect(piece).toHaveText(names[2]);
    await page.getByRole("button", { name: /^Not yet/ }).click();

    await page.waitForURL((u) => u.searchParams.get("phase") === "pairs");
    await expect(page.getByText("Now, between these two…")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Which would you reach for first?" })).toBeVisible();
    const choose = page.getByRole("button", { name: /^Choose / });
    const done = page.getByRole("heading", { name: "That’s everything for now" });
    const pairKey = () => choose.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")).join("|"));
    const answerPair = async () => {
      const before = await pairKey();
      await choose.first().click();
      await expect.poll(async () => (await done.isVisible()) || (await pairKey()) !== before).toBe(true);
    };

    const firstChoice = ((await choose.first().getAttribute("aria-label")) ?? "").replace(/^Choose /, "");
    await answerPair();
    await expect(done).toBeHidden();
    await page.getByRole("button", { name: `Undo: ${firstChoice}` }).click();
    await expect(page.getByRole("button", { name: `Choose ${firstChoice}` })).toHaveAttribute("aria-pressed", "true");
    await answerPair();
    for (let i = 0; i < 6 && !(await done.isVisible()); i++) await answerPair();
    await expect(done).toBeVisible();

    await page.getByRole("link", { name: "See your ranking", exact: true }).click();
    await page.waitForURL((u) => u.pathname === `${home}/results`);
    await expect(page.getByText("What you love most")).toBeVisible();
    const rows = page.getByRole("region", { name: "Your order" }).getByRole("listitem");
    await expect(rows).toHaveCount(3);
    await expect(page.getByRole("region", { name: "Still deciding" })).toContainText(names[2]);

    await page.getByText("Set aside", { exact: true }).click();
    const broughtBack = landed(page, "DELETE", /\/dispositions\/[^/]+$/);
    await page.getByRole("button", { name: /bring back/i }).click();
    await broughtBack;
    await expect(page.getByText("Set aside", { exact: true })).toHaveCount(0);

    const second = await rows.nth(1).getByRole("link").innerText();
    const moved = landed(page, "PUT", /\/ranking\/pins\/[^/]+$/);
    await page.getByRole("button", { name: `Move ${second} up` }).click();
    await moved;
    await page.reload();
    await expect(rows.first().getByRole("link")).toHaveText(second);
    await expect(page.getByRole("button", { name: `Unpin ${second}` })).toBeVisible();
    const tablet = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 664 });
    expect(
      await rows.first().getByRole("link").evaluate(
        (el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth && el.clientWidth > 80,
      ),
    ).toBe(true);
    await expect(rows.first().getByText("1", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize(tablet);

    await page.getByRole("button", { name: "Save and share" }).click();
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue(/^E2E Journey Bags, /);
    await page.getByLabel("Name", { exact: true }).fill("My journey keepers");
    const saved = landed(page, "POST", /\/ranking\/save$/);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await saved;
    const link = await page.getByLabel("Link to share").inputValue();
    expect(link).toMatch(/\/shared-results\/[0-9a-f]{64}$/);
    const token = link.split("/").pop() as string;

    await expect(page.getByRole("button", { name: `Unpin ${second}` })).toBeVisible();
    await expect(rows.first().getByRole("link")).toHaveText(second);

    const { db } = getTestDb();
    const results = await db.select().from(sortResultsTable).where(eq(sortResultsTable.collectionId, collectionId));
    expect(results.map((r) => r.status).sort()).toEqual(["draft", "finalized"]);
    const sessions = await db.select().from(sessionsTable).where(eq(sessionsTable.collectionId, collectionId));
    expect(sessions.map((s) => s.status)).toEqual(["completed"]);

    const stranger = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const anon = await stranger.newPage();
    await anon.route("**/api/shared-results/*/photos/**", (route) => route.fulfill({ path: FIXTURE, contentType: "image/webp" }));
    const path = new URL(link).pathname;
    const photo = anon.waitForRequest((r) => new URL(r.url()).pathname.startsWith(`/api/shared-results/${token}/photos/`));
    await anon.goto(path);
    await expect(anon).toHaveURL((u) => u.pathname === path);
    await expect(anon.getByRole("heading", { name: "My journey keepers" })).toBeVisible();
    await photo;
    await expect(anon.locator("main h3").first()).toHaveText(second);
    await stranger.close();
  });
});

test.describe("saved ranking on a phone", () => {
  let path: string;

  test.beforeAll(async () => {
    const ownerId = await seedBaseline();
    const { slug, finalizedResultNumber } = await seedSortScenario(ownerId);
    path = `/collections/${slug}/results/${finalizedResultNumber}`;
  });

  test.beforeEach(async ({ page }) => {
    await page.route("**/api/photo-files/**", (route) => route.fulfill({ path: FIXTURE, contentType: "image/webp" }));
  });

  test("Onward has room above it, Create link stays on one line, share controls are full-size taps, nothing scrolls sideways", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 664 });
    await page.goto(path);
    const noSidewaysScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

    const ranking = page.getByRole("heading", { name: "The full ranking" }).locator("xpath=ancestor::section[1]");
    const eyebrow = page.getByText("Onward", { exact: true });
    const above = (await ranking.boundingBox())!;
    const label = (await eyebrow.boundingBox())!;
    expect(label.y - (above.y + above.height)).toBeGreaterThanOrEqual(39);

    const create = page.getByRole("button", { name: "Create link" });
    const lines = await create.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
    expect(lines).toBe(1);
    expect(await noSidewaysScroll()).toBe(true);

    await create.click();
    const shareRow = [
      page.getByRole("button", { name: "Copy" }),
      page.getByRole("link", { name: "Preview" }),
      page.getByRole("button", { name: "Stop sharing" }),
    ];
    for (const control of shareRow) {
      await expect(control).toBeVisible();
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect(await noSidewaysScroll()).toBe(true);
    await page.getByRole("button", { name: "Stop sharing" }).click();
    const undo = page.getByRole("button", { name: "Undo" });
    await expect(undo).toBeVisible();
    expect((await undo.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });
});
