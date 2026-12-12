import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { benchVerdict } from "./bench-recompute";

const baseline = { n: 480, total: 0, mean: 20, p50: 19.8, p95: 25.4, max: 42.5 };
const at = (p95: number) => ({ ...baseline, p95 });

describe("benchVerdict", () => {
  it("fails on a catastrophic (multiple-x) compare p95 regression", () => {
    const v = benchVerdict(at(baseline.p95 * 4.5), baseline);
    expect(v.failed).toBe(true);
  });

  it("passes at the hardware-noise ratio CI actually observes", () => {
    const v = benchVerdict(at(baseline.p95 * 1.6), baseline);
    expect(v.failed).toBe(false);
  });
});

describe("bench-recompute entrypoint", () => {
  it("exits non-zero when the bench cannot run (a broken gate is not a pass)", () => {
    const res = spawnSync(
      "npx",
      ["tsx", join(__dirname, "bench-recompute.ts"), "--items=1"],
      {
        env: {
          ...process.env,
          DATABASE_URL_TEST: "postgresql://postgres:test@localhost:1/app_test",
        },
        encoding: "utf8",
      },
    );
    expect(res.stderr).toContain("bench-recompute: FAILED");
    expect(res.status).toBe(1);
  }, 90_000);
});
