import { test, expect } from "@playwright/test";
import { seedBaseline, seedCollections, seedTriageScenario } from "./fixtures/seed";

test.describe("delete a collection", () => {
  let slug: string;

  test.beforeAll(async () => {
    const ownerId = await seedBaseline();
    await seedCollections(ownerId, 1);
    ({ slug } = await seedTriageScenario(ownerId));
  });

  test("owner types the name to permanently delete, then lands on /collections", async ({
    page,
  }) => {
    await page.goto(`/collections/${slug}/edit`);
    await page.getByRole("button", { name: /delete this collection/i }).click();

    const confirmBtn = page.getByRole("button", { name: /^delete collection$/i });
    await expect(confirmBtn).toBeDisabled();
    await page.getByLabel(/to confirm/i).fill("E2E Triage Bags");
    await expect(confirmBtn).toBeEnabled();

    await confirmBtn.click();
    await expect(page).toHaveURL(/\/collections$/);
  });
});
