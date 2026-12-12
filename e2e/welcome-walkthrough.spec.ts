import { test, expect, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import {
  createBetterAuthUser,
  createSessionCookieForUser,
} from "./fixtures/better-auth";

test.use({ storageState: { cookies: [], origins: [] } });

async function signInFresh(
  page: Page,
  context: BrowserContext,
  testInfo: TestInfo,
): Promise<void> {
  const email = `walkthrough-${testInfo.project.name}-${testInfo.workerIndex}-${Date.now()}@example.com`;
  const user = await createBetterAuthUser(email, "Walkthrough E2E");
  const sessionCookie = await createSessionCookieForUser(user.id);
  await context.addCookies([sessionCookie]);

  await page.goto("/collections");
  await page.waitForURL(/\/welcome/, { timeout: 15_000 });
}

async function walkToHandoff(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Show me how" }).click();
  await expect(page.getByRole("heading", { name: "How do you feel about this one?" })).toBeVisible();
  await page.getByRole("button", { name: "Love", exact: true }).click();
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await page.getByRole("button", { name: /not mine/i }).click();
  await expect(page.getByRole("heading", { name: "Which would you reach for first?" })).toBeVisible();
  await page.getByRole("button", { name: "Tie", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your ranking so far" })).toBeVisible();
  await expect(page.getByText(/waiting, whenever you want them/i)).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("link", { name: "Start a collection" })).toBeVisible();
}

test("zero-collection first login walks through and hands off", async ({ context, page }, testInfo) => {
  await signInFresh(page, context, testInfo);
  await expect(page).toHaveURL(/\/welcome/);

  await walkToHandoff(page);

  await page.getByRole("link", { name: "Start a collection" }).click();
  await expect(page).toHaveURL(/\/collections\/new/);
});

test("finishing then exploring dismisses for good", async ({ context, page }, testInfo) => {
  await signInFresh(page, context, testInfo);
  await walkToHandoff(page);

  await page.getByRole("button", { name: /explore on my own/i }).click();
  await expect(page).toHaveURL(/\/collections$/);

  await page.reload();
  await expect(page).toHaveURL(/\/collections$/);
});

test("leave tutorial mid-walkthrough dismisses too", async ({ context, page }, testInfo) => {
  await signInFresh(page, context, testInfo);

  await page.getByRole("button", { name: "Show me how" }).click();
  await expect(page.getByRole("heading", { name: "How do you feel about this one?" })).toBeVisible();
  await page.getByRole("button", { name: "Love" }).click();

  await page.getByRole("button", { name: "Leave tutorial" }).click();
  await expect(page).toHaveURL(/\/collections$/);

  await page.reload();
  await expect(page).toHaveURL(/\/collections$/);
});
