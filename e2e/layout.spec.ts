import { test, expect } from "@playwright/test";
import { seedBaseline, seedCollections } from "./fixtures/seed";
import { ROUTE, hasHorizontalOverflow } from "./fixtures/ui";


test.beforeAll(async () => {
  const userId = await seedBaseline();
  await seedCollections(userId, 3);
});

function viewport(): "tablet" | "phone" | "desktop" {
  return test.info().project.name as "tablet" | "phone" | "desktop";
}

test("login page fits the viewport and has tap-sized controls", async ({
  page,
}) => {
  await page.context().clearCookies();
  await page.goto("/login");

  expect(await hasHorizontalOverflow(page), "login overflows horizontally").toBe(
    false,
  );

  const googleSignIn = page.getByRole("button", {
    name: "Continue with Google",
  });
  const box = await googleSignIn.boundingBox();
  expect(box, "Google sign-in button not found").not.toBeNull();
  if (viewport() !== "desktop") {
    expect(
      box!.height,
      "Google sign-in button under 44px tap target",
    ).toBeGreaterThanOrEqual(43.5);
  }
});

test("collections page renders the grid without overflow when authenticated", async ({
  page,
}) => {
  await page.goto("/collections");
  await expect(page).toHaveURL(ROUTE.collections);

  await expect(
    page.getByText("E2E Collection", { exact: false }).first(),
  ).toBeVisible();

  expect(
    await hasHorizontalOverflow(page),
    `collections overflows horizontally on ${viewport()}`,
  ).toBe(false);
});
