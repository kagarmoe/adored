import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  seedBaseline,
  seedSortScenario,
  seedMembersScenario,
  seedJourneyScenario,
} from "./fixtures/seed";

const FIXTURE = "e2e/fixtures/sample-images/labeled/a11y.webp";
const THEMES = ["light", "dark"] as const;
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

let slug = "";
let membersSlug = "";
let finalizedResultNumber = 0;
let triageSlug = "";

test.beforeAll(async () => {
  const ownerId = await seedBaseline();
  ({ slug, finalizedResultNumber } = await seedSortScenario(ownerId));
  ({ slug: membersSlug } = await seedMembersScenario(ownerId));
  ({ slug: triageSlug } = await seedJourneyScenario(ownerId, 3));
});

interface Finding {
  theme: string;
  screen: string;
  rule: string;
  impact: string;
  help: string;
  targets: string;
}

async function scan(page: Page, theme: string, screen: string): Promise<Finding[]> {
  const { violations, passes } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  // eslint-disable-next-line no-console
  console.log(`[a11y] ${screen}/${theme}: ${passes.length} checks passed, ${violations.length} violation(s)`);
  return violations.map((v) => ({
    theme,
    screen,
    rule: v.id,
    impact: v.impact ?? "",
    help: v.help,
    targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | "),
  }));
}

function blocking(all: Finding[]): Finding[] {
  return all.filter((f) => f.impact === "serious" || f.impact === "critical");
}

function report(findings: Finding[]): string {
  if (findings.length === 0) return "none";
  return findings
    .map((f) => `  [${f.impact}] ${f.rule} — ${f.screen} (${f.theme}): ${f.help}\n      ${f.targets}`)
    .join("\n");
}

async function setTheme(page: Page, theme: string): Promise<void> {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem("pi-theme", t);
    } catch {
    }
  }, theme);
}

for (const theme of THEMES) {
  test(`a11y: core authed screens — no serious/critical violations (${theme})`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "tablet", "a11y is viewport-independent; scanned once on tablet");
    test.setTimeout(120_000);
    await setTheme(page, theme);
    for (const pattern of ["**/api/photo-files/**", "**/pool/photos/**/file*"]) {
      await page.route(pattern, (route) => route.fulfill({ path: FIXTURE, contentType: "image/webp" }));
    }

    const screens: [string, string][] = [
      ["collections", "/collections"],
      ["collection-workspace", `/collections/${slug}`],
      ["home-archived", `/collections/${slug}?status=archived`],
      ["collections-archived", "/collections?status=archived"],
      ["item-detail", `/collections/${slug}/items/1`],
      ["ranking", `/collections/${slug}/results`],
      ["saved-ranking", `/collections/${slug}/results/${finalizedResultNumber}`],
      ["members", `/collections/${membersSlug}/members`],
      ["profile", "/profile"],
      ["sort", `/collections/${triageSlug}/sort`],
    ];

    const findings: Finding[] = [];
    for (const [name, url] of screens) {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await expect(page, `${name} landed`).toHaveURL((u) => u.pathname === url.split("?")[0]);
      await page.waitForTimeout(400);
      findings.push(...(await scan(page, theme, name)));
    }
    const fail = blocking(findings);
    expect(fail, `serious/critical a11y violations:\n${report(fail)}`).toEqual([]);
  });
}

for (const theme of THEMES) {
  test(`a11y: unauthenticated login — no serious/critical violations (${theme})`, async ({ page, context }, testInfo) => {
    test.skip(testInfo.project.name !== "tablet", "a11y is viewport-independent; scanned once on tablet");
    await context.clearCookies();
    await setTheme(page, theme);

    const findings: Finding[] = [];
    await page.goto("/login");
    await page.waitForTimeout(300);
    findings.push(...(await scan(page, theme, "login")));
    const fail = blocking(findings);
    expect(fail, `serious/critical a11y violations:\n${report(fail)}`).toEqual([]);
  });
}
