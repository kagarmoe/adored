import { test } from "@playwright/test";
import {
  seedBaseline,
  seedSortScenario,
  seedMembersScenario,
  seedJourneyScenario,
  seedWorkspaceStates,
  seedNamedCollection,
} from "../fixtures/seed";
import { getTestDb } from "../fixtures/db";
import { CollectionPreferenceItemRepository } from "@/server/repositories/implementations/CollectionPreferenceItemRepository";
import { ItemDispositionRepository } from "@/server/repositories/implementations/ItemDispositionRepository";
import { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { PhotoRepository } from "@/server/repositories/implementations/PhotoRepository";
import { SortResultService } from "@/server/services/SortResultService";

const FIXTURE = "public/onboarding/blue-mixing-bowl.webp";

let slug = "";
let membersSlug = "";
let finalizedResultNumber = 0;
let ownerId = "";
let waitingSlug = "";
let setAsideSlug = "";
let pausedSlug = "";
let pairsSlug = "";
let workspacePoolFirstSlug = "";
let workspaceItemsFirstSlug = "";
let archivedSlug = "";
const only = process.env.SHOTS?.split(",");

test.beforeAll(async () => {
  ownerId = await seedBaseline();
  const sorted = await seedSortScenario(ownerId);
  ({ slug, finalizedResultNumber } = sorted);
  await SortResultService.fromDb(getTestDb().db).pinItem(sorted.collectionId, ownerId, sorted.itemIds[1], 1);
  ({ slug: membersSlug } = await seedMembersScenario(ownerId));


  const waiting = await seedJourneyScenario(ownerId, 2);
  waitingSlug = waiting.slug;
  const { db } = getTestDb();
  await new CollectionPreferenceItemRepository(db).create({
    collectionId: waiting.collectionId,
    curatorId: ownerId,
    itemId: waiting.itemIds[0],
    score: 0.875,
    confidence: 0.1,
    rankBucket: "top",
    comparisonCount: 1,
  });
  await new ItemDispositionRepository(db).upsert({
    collectionId: waiting.collectionId,
    curatorId: ownerId,
    itemId: waiting.itemIds[1],
    disposition: "deferred",
  });

  await new ItemRepository(db).update(waiting.itemIds[0], {
    story:
      "To my niece, who always borrowed it for weekend trips — I hope it carries her somewhere good.",
  });
  await new PhotoRepository(db).create({
    itemId: waiting.itemIds[0], collectionId: waiting.collectionId, blobKey: "e2e-placeholder",
    filename: "second-look.jpg", mimeType: "image/jpeg", fileSize: 1, uploadedBy: ownerId, isHero: false,
  });

  const setAside = await seedJourneyScenario(ownerId, 2);
  setAsideSlug = setAside.slug;
  await new ItemDispositionRepository(db).upsert({
    collectionId: setAside.collectionId,
    curatorId: ownerId,
    itemId: setAside.itemIds[0],
    disposition: "set_aside",
  });

  const paused = await seedJourneyScenario(ownerId, 2);
  pausedSlug = paused.slug;
  const pausedSession = await new SessionRepository(db).findActive(
    paused.collectionId,
    ownerId,
  );
  if (!pausedSession) throw new Error("capture: paused seed had no active session to pause");
  await new SessionRepository(db).update(pausedSession.id, { status: "paused" });

  const workspace = await seedWorkspaceStates(ownerId);
  workspacePoolFirstSlug = workspace.poolOnly.slug;
  workspaceItemsFirstSlug = workspace.itemsOnly.slug;

  const archived = await seedJourneyScenario(ownerId, 3);
  archivedSlug = archived.slug;
  await new ItemRepository(db).softDelete(archived.itemIds[0]);
  await seedNamedCollection(ownerId, "E2E Archived shelf", "archived");

  const pairsSeed = await seedJourneyScenario(ownerId, 2);
  pairsSlug = pairsSeed.slug;
  for (const itemId of pairsSeed.itemIds) {
    await new CollectionPreferenceItemRepository(db).create({
      collectionId: pairsSeed.collectionId, curatorId: ownerId, itemId,
      score: 0.875, confidence: 0.1, rankBucket: "top", comparisonCount: 1,
    });
  }
});

for (const theme of ["light", "dark"] as const) {
  test(`capture ${theme}`, async ({ page, browser }, testInfo) => {
    const { slug: triageSlug } = await seedJourneyScenario(ownerId, 3);

    await page.addInitScript((t) => {
      try {
        localStorage.setItem("pi-theme", t);
      } catch {
      }
    }, theme);
    await page.route("**/pool/photos/**/file*", (route) =>
      route.fulfill({ path: FIXTURE, contentType: "image/webp" }),
    );
    await page.route("**/api/photo-files/**", (route) =>
      route.fulfill({ path: FIXTURE, contentType: "image/webp" }),
    );

    const proj = testInfo.project.name;
    const surfaces: [string, string][] = [
      ["collections", "/collections"],
      ["collections-archived", "/collections?status=archived"],
      ["home", `/collections/${slug}`],
      ["home-pool-first", `/collections/${workspacePoolFirstSlug}`],
      ["home-items-first", `/collections/${workspaceItemsFirstSlug}`],
      ["home-archived", `/collections/${archivedSlug}?status=archived`],
      ["item-detail", `/collections/${slug}/items/1`],
      ["item-detail-story", `/collections/${waitingSlug}/items/1`],
      ["ranking", `/collections/${slug}/results`],
      ["saved-ranking", `/collections/${slug}/results/${finalizedResultNumber}`],
      ["members", `/collections/${membersSlug}/members`],
      ["profile", "/profile"],
      ["collection-settings", `/collections/${slug}/edit`],
      ["sort-feelings", `/collections/${triageSlug}/sort`],
      ["sort-not-yet", `/collections/${waitingSlug}/sort`],
      ["sort-pairs", `/collections/${pairsSlug}/sort?phase=pairs`],
      ["ranking-set-aside", `/collections/${setAsideSlug}/results`],
      ["collection-paused", `/collections/${pausedSlug}`],
      ["item-detail", `/collections/${workspaceItemsFirstSlug}/items/1`],
      ["pool", `/collections/${workspacePoolFirstSlug}/pool`],
    ].filter(([n]) => !only || only.includes(n)) as [string, string][];
    for (const [name, url] of surfaces) {
      await page.goto(url);
      await page
        .getByRole("img")
        .first()
        .waitFor({ state: "visible", timeout: 10_000 })
        .catch(() => {});
      await page.evaluate(() => {
        for (const img of document.images) img.loading = "eager";
        window.scrollTo(0, document.body.scrollHeight);
      });
      await page
        .waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0), null, {
          timeout: 10_000,
        })
        .catch(() => {});
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(400);
      await page.screenshot({
        path: `pr-screenshots/${name}-${theme}-${proj}.png`,
        fullPage: true,
      });
    }

    const shot = (n: string) =>
      page.screenshot({ path: `pr-screenshots/${n}-${theme}-${proj}.png`, fullPage: true });

    if (!only || only.includes("login")) {
      const anon = await browser.newContext({
        storageState: { cookies: [], origins: [] },
        viewport: page.viewportSize() ?? undefined,
      });
      const anonPage = await anon.newPage();
      await anonPage.addInitScript((t) => {
        try {
          localStorage.setItem("pi-theme", t);
        } catch {
        }
      }, theme);
      await anonPage.goto("/login");
      await anonPage.waitForTimeout(400);
      await anonPage.screenshot({ path: `pr-screenshots/login-${theme}-${proj}.png`, fullPage: true });
      await anon.close();
    }

    if (!only || only.includes("result-revision-note")) {
      await page.goto(`/collections/${slug}/results`);
      if ((await page.getByRole("button", { name: /^Unpin / }).count()) === 0) {
        const pinned = page.waitForResponse((r) => r.url().includes("/ranking/pins/") && r.ok());
        await page.getByRole("button", { name: /^Move .* down$/ }).first().click();
        await pinned;
        await page.waitForLoadState("networkidle");
      }
      await page.goto(`/collections/${slug}/results/${finalizedResultNumber}`);
      await page.getByRole("button", { name: "Make a revision" }).click();
      await page.getByRole("group", { name: "Before you revise" }).waitFor({ state: "visible", timeout: 10_000 });
      await page.waitForTimeout(400);
      await shot("result-revision-note");
      await page.getByRole("button", { name: "Keep my ranking" }).click();
    }

    if (!only || only.includes("pool-selected")) {
      await page.goto(`/collections/${workspacePoolFirstSlug}/pool`);
      await page.getByRole("img").first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
      await page.getByRole("button", { name: "pool 1", exact: true }).click();
      await page.getByRole("button", { name: "pool 2", exact: true }).click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `pr-screenshots/pool-selected-${theme}-${proj}.png` });
    }

    if (only && !only.includes("item-delete-confirm")) return;

    await page.goto(`/collections/${slug}/items/1`);
    await page.getByRole("img").first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByText("Delete this item for good?").waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForTimeout(400);
    await shot("item-delete-confirm");
    await page.getByRole("button", { name: "Keep" }).click();
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Archive" }).click();
    await page.getByRole("button", { name: "Undo", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForTimeout(400);
    await shot("items-removed-undo");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByRole("link", { name: /view/i }).first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(400);
    if (only) return;

    await page.goto("/welcome");

    await page.getByRole("heading", { name: "Rediscover what you love." }).waitFor();
    await page.waitForTimeout(400);
    await shot("welcome-1-purpose");

    await page.getByRole("button", { name: "Show me how" }).click();
    await page.getByRole("heading", { name: "How do you feel about this one?" }).waitFor();
    await page.getByRole("img").first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(400);
    await shot("welcome-2-triage");
    await page.getByRole("button", { name: "Love", exact: true }).click();
    await page.getByRole("button", { name: "Like", exact: true }).click();
    await page.getByRole("button", { name: "Maybe", exact: true }).click();

    await page.getByRole("heading", { name: "Which would you reach for first?" }).waitFor();
    await page.getByRole("img").first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(400);
    await shot("welcome-3-compare");
    await page.getByRole("button", { name: "Tie", exact: true }).click();

    await page.getByRole("heading", { name: "Your ranking so far" }).waitFor();
    await page.getByRole("img").first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(400);
    await shot("welcome-4-standing");

    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("heading", { name: "Now, your turn." }).waitFor();
    await page.waitForTimeout(400);
    await shot("welcome-5-handoff");
  });
}
