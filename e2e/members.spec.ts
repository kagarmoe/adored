import { test, expect } from "@playwright/test";
import { closeDb } from "./fixtures/db";
import { seedBaseline, seedMembersScenario } from "./fixtures/seed";


let collectionId: string;

test.beforeAll(async () => {
  const ownerId = await seedBaseline();
  ({ collectionId } = await seedMembersScenario(ownerId));
});

test.afterAll(async () => {
  await closeDb();
});

test("owner sees both RoleBadges and the email-only InviteForm", async ({ page }) => {
  await page.goto(`/collections/${collectionId}/members`);

  await expect(page).toHaveURL(new RegExp(`/collections/${collectionId}/members`));

  await expect(page.getByText("Owner", { exact: true })).toBeVisible();
  await expect(page.getByText("Curator", { exact: true })).toBeVisible();

  await expect(page.getByLabel("Invite by email")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Send invite" }),
  ).toBeVisible();
});

test("Remove is gated to the non-owner row", async ({ page }) => {
  await page.goto(`/collections/${collectionId}/members`);
  await expect(page.getByText("Curator", { exact: true })).toBeVisible();

  await expect(page.getByRole("button", { name: "Remove" })).toHaveCount(1);

  const curatorCard = page.getByRole("listitem").filter({ hasText: "Curator" });
  await expect(
    curatorCard.getByRole("button", { name: "Remove" }),
  ).toBeVisible();
  const ownerCard = page.getByRole("listitem").filter({ hasText: "Owner" });
  await expect(
    ownerCard.getByRole("button", { name: "Remove" }),
  ).toHaveCount(0);
});

test("submitting a valid email shows the announced success", async ({ page }) => {
  await page.goto(`/collections/${collectionId}/members`);

  const email = `invitee-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@adored.test`;

  await page.getByLabel("Invite by email").fill(email);
  await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().includes(`/api/collections/${collectionId}/invitations`) &&
        r.request().method() === "POST",
    ),
    page.getByRole("button", { name: "Send invite" }).click(),
  ]);

  const status = page.getByRole("status").filter({ hasText: /Invitation sent successfully/ });
  await expect(status).toBeVisible();
  await expect(status).toHaveText(/Invitation sent successfully/);
});
