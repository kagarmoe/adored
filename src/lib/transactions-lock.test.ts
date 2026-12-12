import { describe, expect, it, vi } from "vitest";
import { lockCollectionCurator } from "./transactions";
import type { Database } from "@/lib/db";

describe("lockCollectionCurator", () => {
  it("takes a transaction-scoped advisory lock keyed on (collectionId, curatorId)", async () => {
    const execute = vi.fn().mockResolvedValue(undefined);
    const tx = { execute } as unknown as Database;

    await lockCollectionCurator(tx, "col_123", "cur_456");

    expect(execute).toHaveBeenCalledTimes(1);
    const serialized = JSON.stringify(execute.mock.calls[0][0]);
    expect(serialized).toContain("pg_advisory_xact_lock");
    expect(serialized).toContain("hashtext");
    expect(serialized).toContain("col_123");
    expect(serialized).toContain("cur_456");
  });
});
