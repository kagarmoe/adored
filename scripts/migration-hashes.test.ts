import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const MIGRATIONS_DIR = new URL("../drizzle/", import.meta.url);

const APPLIED: Record<string, string> = {
  "0000_init.sql":
    "3981d91e99ea8e664b851101c6e33975cf958d09d998b16d4ae273944e7f04d3",
  "0001_clumsy_ser_duncan.sql":
    "aceebe52c3e65fe02b7b1a42964544fb221908ddc854e078dd5f230780d9ecf1",
  "0002_illegal_the_watchers.sql":
    "aaf60879b5a57b8698a9c1075a7f98918c8dbe2d26692198806ca436ba734472",
  "0003_blushing_shape.sql":
    "8de9c4fa6b15e011a11c4c6775dac954d5dd88756ac050459dacdb0bfd187201",
};

function sha256(file: string): string {
  return createHash("sha256")
    .update(readFileSync(new URL(file, MIGRATIONS_DIR)))
    .digest("hex");
}

describe("drizzle migration content hashes", () => {
  const onDisk = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  it("no migration is added or removed without pinning it", () => {
    expect(onDisk).toEqual(Object.keys(APPLIED).sort());
  });

  it.each(Object.keys(APPLIED))("%s content is unchanged", (file) => {
    expect(sha256(file)).toBe(APPLIED[file]);
  });
});
