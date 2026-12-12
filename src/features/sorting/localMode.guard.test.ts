import { describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

describe("local mode is walkthrough-only", () => {
  it("production routes never use local mode", () => {
    const hits = execSync(
      String.raw`grep -rlnE 'kind:[[:space:]]*["'\'']local["'\'']' src/app/collections || true`,
      { encoding: "utf8" },
    ).trim();
    expect(hits).toBe("");
  });
});
