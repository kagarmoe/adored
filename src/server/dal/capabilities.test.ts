import { describe, expect, it } from "vitest";
import {
  CAPABILITIES,
  resolveEffectiveRole,
  roleSatisfies,
} from "./capabilities";
import type { Operation } from "./capabilities";

describe("resolveEffectiveRole", () => {
  it("returns 'owner' when userId matches ownerId — even with no membership row", () => {
    const collection = { ownerId: "user-1" };
    expect(resolveEffectiveRole(collection, null, "user-1")).toBe("owner");
  });

  it("returns 'owner' when userId matches ownerId — even when a membership row also exists", () => {
    const collection = { ownerId: "user-1" };
    const membership = { id: "mem-1" };
    expect(resolveEffectiveRole(collection, membership, "user-1")).toBe("owner");
  });

  it("returns 'curator' when userId does NOT match ownerId but a membership row exists", () => {
    const collection = { ownerId: "owner-user" };
    const membership = { id: "mem-1" };
    expect(resolveEffectiveRole(collection, membership, "curator-user")).toBe("curator");
  });

  it("returns null when userId does NOT match ownerId and no membership row", () => {
    const collection = { ownerId: "owner-user" };
    expect(resolveEffectiveRole(collection, null, "intruder")).toBeNull();
  });
});

describe("roleSatisfies", () => {
  it("owner satisfies 'owner'", () => {
    expect(roleSatisfies("owner", "owner")).toBe(true);
  });

  it("owner satisfies 'curator'", () => {
    expect(roleSatisfies("owner", "curator")).toBe(true);
  });

  it("curator satisfies 'curator'", () => {
    expect(roleSatisfies("curator", "curator")).toBe(true);
  });

  it("curator does NOT satisfy 'owner'", () => {
    expect(roleSatisfies("curator", "owner")).toBe(false);
  });
});

describe("CAPABILITIES map — policy VALUES pinned per operation (purses-j9qf Task 2)", () => {
  const EXPECTED: Record<Operation, Role> = {
    "invitations:read": "owner",
    "collection:manage": "owner",
    "collection:purge": "owner",
    "collection:audit": "owner",
    "members:manage": "owner",
    "invitations:manage": "owner",
    "items:purge": "owner",
    "collection:read": "curator",
    "members:read": "curator",
    "items:read": "curator",
    "items:write": "curator",
    "photos:write": "curator",
    "sessions:write": "curator",
    "preferences:write": "curator",
  };

  it("EXPECTED covers EVERY operation and only real operations (drives newly-added ops to fail)", () => {
    const actualOps = Object.keys(CAPABILITIES).sort();
    const assertedOps = Object.keys(EXPECTED).sort();
    expect(assertedOps).toEqual(actualOps);
    expect(actualOps).toHaveLength(14);
  });

  it.each(Object.keys(CAPABILITIES) as Operation[])(
    "CAPABILITIES[%s] equals the pinned required role",
    (op) => {
      expect(CAPABILITIES[op]).toBe(EXPECTED[op]);
    },
  );
});
