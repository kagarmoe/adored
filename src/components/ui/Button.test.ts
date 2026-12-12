import { describe, expect, it } from "vitest";
import { buttonVariants } from "./Button";

describe("Button secondary variant", () => {
  it("rims the secondary button in both themes with ink-soft (1.4.11)", () => {
    const secondary = buttonVariants({ variant: "secondary" });
    expect(secondary).toMatch(/(^|\s)border(\s|$)/);
    expect(secondary).toContain("border-ink-soft");
    expect(secondary).not.toContain("dark:border");
  });
});
