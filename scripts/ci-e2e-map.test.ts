import { globSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const start = ci.indexOf("- name: Select e2e specs");
const block = ci.slice(start, ci.indexOf("- name: Run e2e", start));
const listed = new Set(block.match(/e2e\/[\w-]+\.spec\.ts/g) ?? []);
const onDisk = readdirSync(new URL("../e2e/", import.meta.url))
  .filter((f) => f.endsWith(".spec.ts"))
  .map((f) => `e2e/${f}`);
describe("ci.yml e2e area map", () => {
  it("finds the selection step", () => {
    expect(start).toBeGreaterThan(-1);
    expect(listed.size).toBeGreaterThan(3);
  });
  it("lists every e2e spec on disk in the floor or an area", () => {
    expect(onDisk.filter((s) => !listed.has(s))).toEqual([]);
  });
  it("lists only specs that exist", () => {
    expect([...listed].filter((s) => !onDisk.includes(s))).toEqual([]);
  });
});

describe("ci.yml changes filters", () => {
  const repoRoot = new URL("../", import.meta.url).pathname;
  const filters = ci.slice(ci.indexOf("filters: |"), ci.indexOf("\n  e2e:"));
  const paths = [...filters.matchAll(/^\s+- '([^']+)'$/gm)].map((m) => m[1]);
  it("finds the filter list", () => {
    expect(paths.length).toBeGreaterThan(20);
  });
  it("every pattern matches at least one path", () => {
    const rootCatchAll = /^\*\.[a-z]+$/;
    const skipNodeModules = (p: string) => /(^|\/)node_modules$/.test(p);
    const missing = paths.filter((p) => !rootCatchAll.test(p) && globSync(p, { cwd: repoRoot, exclude: skipNodeModules }).length === 0);
    expect(missing).toEqual([]);
  });
});
