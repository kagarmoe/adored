import { test, expect } from "@playwright/test";
import {
  LOGGED_OUT,
  ROUTE,
  hasHorizontalOverflow,
} from "./fixtures/ui";

test.use({ storageState: LOGGED_OUT });

test("/ redirects to /login when logged out", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(ROUTE.login);
});

test("/collections redirects to /login when logged out", async ({ page }) => {
  await page.goto("/collections");
  await expect(page).toHaveURL(ROUTE.login);
});

test("/login renders the Google-only auth surface without overflow", async ({
  page,
}) => {
  await page.goto("/login");
  await expect(page).toHaveURL(ROUTE.login);

  await expect(page.getByRole("heading", { name: "Adored" })).toBeVisible();
  await expect(page.getByText("Find the things you love.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continue with Google" }),
  ).toBeVisible();
  await expect(page.getByPlaceholder("you@example.com")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /create an account/i })).toHaveCount(0);

  expect(await hasHorizontalOverflow(page), "page overflows horizontally").toBe(
    false,
  );
});
