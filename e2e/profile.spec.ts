import { test, expect } from "@playwright/test";


test("saving a new display name reflects in the header without a reload", async ({
  page,
}) => {
  const uniqueName = `Adored E2E ${crypto.randomUUID()}`;

  await page.goto("/profile");

  const nameField = page.getByLabel("Name", { exact: true });
  await expect(nameField).toBeVisible();

  await nameField.fill(uniqueName);

  await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().includes("/api/users/me") &&
        r.request().method() === "PATCH" &&
        r.ok(),
    ),
    page.getByRole("button", { name: "Save changes" }).click(),
  ]);

  await expect(
    page.getByRole("banner").getByText(uniqueName, { exact: true }),
  ).toBeVisible({ timeout: 15_000 });

  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByRole("status")).toHaveText(/Saved/);
});

test("profile links to tutorials and the completed sort tutorial", async ({ page }) => {
  await page.goto("/profile");

  await expect(page.getByRole("heading", { name: "Your profile" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Tutorials" })).toBeVisible();

  await page.getByRole("link", { name: "Sort and refine" }).click();
  await expect(page).toHaveURL(/\/tutorials\/sort$/);
  await expect(
    page.getByRole("heading", { name: "Rediscover what you love." }),
  ).toBeVisible();
});
