import { test, expect } from "@playwright/test";
import { ROUTE } from "./fixtures/ui";
import { DISMISS_KEY } from "@/features/onboarding/dismissal";


test.beforeEach(async ({ context }) => {
  await context.addCookies([
    {
      name: DISMISS_KEY,
      value: "1",
      url: "http://127.0.0.1:3100",
    },
  ]);
});

test("authenticated storageState reaches /collections", async ({ page }) => {
  await page.goto("/collections");

  await expect(page).toHaveURL(ROUTE.collections);
});

test("authenticated storageState survives a fresh protected navigation", async ({
  page,
}) => {
  await page.goto("/collections");
  await expect(page).toHaveURL(ROUTE.collections);

  await page.goto("/collections");
  await expect(page).toHaveURL(ROUTE.collections);
});
