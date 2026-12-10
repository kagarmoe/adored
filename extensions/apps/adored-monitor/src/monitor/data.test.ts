import { expect, test } from "bun:test";
import { extractLatestBySpec, type SiteCheck, type SignupSummary } from "./data.ts";

test("extractLatestBySpec picks matching modelName and specName", () => {
  const results = [
    {
      modelName: "adored-monitor",
      specName: "siteCheck",
      content: {
        baseUrl: "https://adored.kimberlygarmoe.com",
        checkedAt: "2026-12-10T08:00:00Z",
        ok: true,
        latencyMs: 120,
        endpoints: [],
      },
    },
    {
      modelName: "adored-monitor",
      specName: "signupSummary",
      content: {
        checkedAt: "2026-12-10T08:00:00Z",
        totalUsers: 4,
        signupsLast24h: 1,
        signupsLast7d: 2,
        totalCollections: 6,
        totalItems: 30,
        recentUsers: [],
      },
    },
  ];

  const site = extractLatestBySpec<SiteCheck>(results, "adored-monitor", "siteCheck");
  const signups = extractLatestBySpec<SignupSummary>(results, "adored-monitor", "signupSummary");

  expect(site?.ok).toBe(true);
  expect(signups?.totalUsers).toBe(4);
  expect(extractLatestBySpec(results, "adored-monitor", "missing")).toBeNull();
});
