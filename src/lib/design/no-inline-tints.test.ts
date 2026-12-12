import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const TINT =
  /\b(?:bg|text|border|ring|outline|fill|stroke|divide|from|via|to|shadow|decoration|placeholder|caret|accent)-(?:[a-z0-9]+(?:-[a-z0-9]+)*\/(?:\d{1,3}|\[[^\]]+\]|\([^)]+\))|\[(?:#|rgb|hsl))/g;

const root = new URL("../../", import.meta.url).pathname;
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe("no inline alpha tints", () => {
  const files = sources(root);
  it("scans the real source tree (a scan of nothing is a false green)", () => {
    expect(files.length).toBeGreaterThan(100);
  });
  it("no colour utility carries an /NN opacity modifier", () => {
    const hits = files.flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(TINT)].map((m) => `${f.slice(root.length)}: ${m[0]}`),
    );
    expect(hits).toEqual([]);
  });
});
