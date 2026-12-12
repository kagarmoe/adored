import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { UnauthorizedError } from "@/lib/auth";
import {
  DeleteResultStateError,
  SupersedeStateError,
  RevisionDiscardsPinsError,
  FinalizeStateError,
  PinTargetError,
  NothingToSaveError,
  SaveKeyConflictError,
} from "@/server/services/SortResultService";
import { CurrentSessionExistsError } from "@/server/repositories/implementations/SessionRepository";
import { PreferenceExistsError } from "@/server/api/dispositions";
import { PoolGroupError } from "@/server/services/ItemService";
import { ItemInResultError } from "@/server/services/ItemPurgeService";
import { InvitationAcceptError } from "@/server/services/InvitationAcceptService";

/**
 * Carries its own HTTP status. For call sites that need a status the domain
 * errors below don't express (route-level auth/validation short-circuits).
 */
export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/**
 * Shared error-to-HTTP-response mapper for API route handlers.
 *
 * Maps well-known error types to their canonical HTTP status codes so every
 * route returns consistent, correct responses without duplicated catch logic.
 * Routes should call this in their catch block and return the result directly.
 *
 * Mapping:
 *   SyntaxError              → 400 "Invalid JSON"
 *   ZodError                 → 400 "Invalid input" + flatten details
 *   DeleteResultStateError
 *   | SupersedeStateError
 *   | FinalizeStateError
 *   | CurrentSessionExistsError → 409 (error.message)
 *   | PreferenceExistsError
 *   | ItemInResultError        → 409 (error.message)
 *   NothingToSaveError
 *   | SaveKeyConflictError    → 409 (error.message + error.code, so the client can tell them apart)
 *   RevisionDiscardsPinsError → 409 (error.message + code + pinCount)
 *   PoolGroupError            → 409 if code "conflict", else 400 (error.message)
 *   HttpError
 *   | InvitationAcceptError   → error.status (error.message)
 *   PinTargetError → 404 (error.message)
 *   UnauthorizedError
 *   | Error("Unauthorized")  → 401
 *   anything else            → 500 "Something went wrong. Please try again." + errorId
 *                              (full structured error logged server-side as [api_error],
 *                              keyed by that errorId; never echoed except locally)
 *
 * The messages echoed above are curated copy authored on the typed error itself,
 * never driver text — which is why this is the ONLY place allowed to read
 * error.message (enforced by the no-restricted-syntax rule on src/app/api).
 */
export function errorResponse(error: unknown): NextResponse {
  if (error instanceof SyntaxError) {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (error instanceof ZodError) {
    return NextResponse.json(
      { error: "Invalid input", details: error.flatten() },
      { status: 400 },
    );
  }
  if (error instanceof RevisionDiscardsPinsError) {
    return NextResponse.json({ error: error.message, code: error.code, pinCount: error.pinCount }, { status: 409 });
  }
  if (error instanceof NothingToSaveError || error instanceof SaveKeyConflictError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
  }
  if (
    error instanceof DeleteResultStateError ||
    error instanceof SupersedeStateError ||
    error instanceof FinalizeStateError ||
    error instanceof CurrentSessionExistsError ||
    error instanceof PreferenceExistsError ||
    error instanceof ItemInResultError
  ) {
    return NextResponse.json({ error: error.message }, { status: 409 });
  }
  if (error instanceof PoolGroupError) {
    return NextResponse.json(
      { error: error.message },
      { status: error.code === "conflict" ? 409 : 400 },
    );
  }
  if (error instanceof HttpError || error instanceof InvitationAcceptError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  if (error instanceof PinTargetError) {
    return NextResponse.json({ error: error.message }, { status: 404 });
  }
  if (
    error instanceof UnauthorizedError ||
    (error instanceof Error && error.message === "Unauthorized")
  ) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const errorId = crypto.randomUUID();
  const detail = describeError(error);
  console.error("[api_error]", JSON.stringify({ errorId, error: detail }));
  return NextResponse.json(
    {
      error: "Something went wrong. Please try again.",
      errorId,
      ...(process.env.NODE_ENV !== "production" ? { detail } : {}),
    },
    { status: 500 },
  );
}

const PG_ERROR_FIELDS = [
  "code",
  "severity",
  "severity_local",
  "detail",
  "hint",
  "position",
  "internal_position",
  "internal_query",
  "where",
  "schema_name",
  "table_name",
  "column_name",
  "constraint_name",
  "file",
  "line",
  "routine",
] as const;

/**
 * Everything extractable from an unknown throwable, as a JSON-serializable record.
 *
 * name/message/stack are read EXPLICITLY because they are non-enumerable: a naive
 * JSON.stringify(error) serializes to "{}" and loses the entire error. `cause` is
 * unwrapped recursively — drizzle/postgres wrap the real driver error underneath.
 */
function describeError(error: unknown, depth = 0): Record<string, unknown> {
  if (!(error instanceof Error)) return { value: String(error) };
  const e = error as Error & Record<string, unknown>;
  const detail: Record<string, unknown> = {
    name: e.name,
    message: e.message,
    stack: e.stack,
  };
  for (const field of PG_ERROR_FIELDS) {
    if (e[field] !== undefined) detail[field] = e[field];
  }
  if (e.cause !== undefined && depth < 4) detail.cause = describeError(e.cause, depth + 1);
  return detail;
}
