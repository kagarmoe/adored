import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const {
  mockGetSession,
  mockGetDb,
  mockRequireAccess,
  mockGetSessionOrNull,
  mockWithTransaction,
  mockLogDbError,
} = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockGetDb: vi.fn(),
  mockRequireAccess: vi.fn(),
  mockGetSessionOrNull: vi.fn(),
  mockWithTransaction: vi.fn(),
  mockLogDbError: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getSession: mockGetSession }));
vi.mock("@/lib/db", () => ({ getDb: mockGetDb }));
vi.mock("@/server/dal/collection-access", () => ({ requireApiCollectionAccess: mockRequireAccess }));
vi.mock("@/server/api/sessions", () => ({
  SessionController: { fromDb: () => ({ getSessionOrNull: mockGetSessionOrNull }) },
}));
vi.mock("@/lib/transactions", () => ({ withTransaction: mockWithTransaction, lockCollectionCurator: vi.fn() }));
vi.mock("@/lib/db-error-log", () => ({ logDbError: mockLogDbError }));

import { POST } from "./route";

const CURATOR = "usr_1";
const COLLECTION = "col_1";
const SESSION = "ses_1";

function req(body: unknown): any {
  return new Request(`http://localhost/api/sessions/${SESSION}/decisions`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetSession.mockResolvedValue({ user: { id: CURATOR } });
  mockGetDb.mockReturnValue({
    select: () => ({ from: () => ({ where: () => Promise.resolve([{ id: "itm_1" }]) }) }),
  });
  mockGetSessionOrNull.mockResolvedValue({ collectionId: COLLECTION, curatorId: CURATOR, status: "active" });
  mockRequireAccess.mockResolvedValue({ ok: true });
});

describe("decisions route — DB failure observability", () => {
  it("does NOT double-log on a tx failure — withTransaction owns the emit — but still returns 500", async () => {
    const boom = new Error("statement timeout");
    (boom as { code?: string }).code = "57014";
    mockWithTransaction.mockRejectedValue(boom);

    const res = await POST(req({ type: "triage", decision: { itemId: "itm_1", result: "top" } }), {
      params: Promise.resolve({ id: SESSION }),
    });

    expect(res.status).toBe(500);
    expect(mockLogDbError).not.toHaveBeenCalled();
  });

  it("passes op + full ids ctx into withTransaction so the seam's emit loses no context", async () => {
    mockWithTransaction.mockResolvedValue({ event: { id: "event_1" }, isNew: false });

    await POST(req({ type: "triage", decision: { itemId: "itm_1", result: "top" }, clientKey: "k1" }), {
      params: Promise.resolve({ id: SESSION }),
    });

    const opts = mockWithTransaction.mock.calls[0][2];
    expect(opts.op).toBe("record_decision");
    expect(opts.ctx).toEqual({ collectionId: COLLECTION, curatorId: CURATOR, sessionId: SESSION });
  });
});
