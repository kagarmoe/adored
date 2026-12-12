import { test, expect } from "@playwright/test";
import { seedBaseline, seedTriageScenario } from "./fixtures/seed";

test.describe("triage hero image", () => {
  let collectionId: string;
  let slug: string;

  test.beforeAll(async () => {
    const ownerId = await seedBaseline();
    ({ collectionId, slug } = await seedTriageScenario(ownerId));
  });

  test("renders the item's hero photo, requested via the collection ULID", async ({ page }) => {
    await page.route("**/api/photo-files/**", (route) =>
      route.fulfill({ path: "e2e/fixtures/sample-images/labeled/sort-images.webp", contentType: "image/webp" }),
    );

    const fileRequest = page.waitForRequest((r) => {
      const url = new URL(r.url());
      return (
        url.pathname.startsWith("/api/photo-files/") &&
        url.searchParams.get("collectionId") === collectionId &&
        !r.url().includes(slug)
      );
    });
    await page.goto(`/collections/${slug}/sort`);
    await fileRequest;

    await expect(page.getByRole("img").first()).toBeVisible();
  });
});
