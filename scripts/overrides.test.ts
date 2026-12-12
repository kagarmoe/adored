import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const pkg = JSON.parse(readFileSync(resolve(__dirname, "../package.json"), "utf8"));
const lock = JSON.parse(readFileSync(resolve(__dirname, "../package-lock.json"), "utf8"));

describe("npm overrides still earn their keep", () => {
  it("postcss: exactly one copy in the tree, at the patched version", () => {
    expect(pkg.overrides.postcss).toBe("$postcss");
    const copies = Object.entries(lock.packages)
      .filter(([path]) => path.endsWith("node_modules/postcss"))
      .map(([, meta]) => (meta as { version: string }).version);
    expect(copies).toEqual(["8.5.29"]);
  });

  it("esbuild: the @esbuild-kit override is still needed AND still applied", () => {
    const stillDependsOnDeadChain = Object.keys(lock.packages).some((p) =>
      p.includes("@esbuild-kit/core-utils"),
    );
    expect(
      stillDependsOnDeadChain,
      "drizzle-kit dropped @esbuild-kit — delete the scoped esbuild override from package.json",
    ).toBe(true);

    const nested = lock.packages["node_modules/@esbuild-kit/core-utils/node_modules/esbuild"] as
      | { version: string }
      | undefined;
    expect(nested?.version, "the scoped override stopped applying").toBe("0.25.12");
  });
});
