
export type DbErrorClass =
  | "unique"
  | "statement_timeout"
  | "deadlock"
  | "serialization_failure"
  | "connection"
  | "unknown";

export interface DbErrorContext {
  collectionId?: string;
  curatorId?: string;
  sessionId?: string;
  itemId?: string;
  resultId?: string;
}

function readPgCode(error: unknown): string | undefined {
  const e = error as { code?: string; cause?: { code?: string } };
  return e?.code ?? e?.cause?.code;
}

export function classifyDbError(error: unknown): DbErrorClass {
  const code = readPgCode(error);
  if (!code) return "unknown";
  switch (code) {
    case "23505":
      return "unique";
    case "57014":
      return "statement_timeout";
    case "40P01":
      return "deadlock";
    case "40001":
      return "serialization_failure";
  }
  if (code.startsWith("08")) return "connection";
  return "unknown";
}

export function logDbError(op: string, ctx: DbErrorContext, error: unknown): void {
  try {
    const code = readPgCode(error);
    const errClass = classifyDbError(error);
    const message = error instanceof Error ? error.message : String(error);
    const rolledBack = errClass === "statement_timeout";

    console.error(
      "[db_error]",
      JSON.stringify({ op, code, class: errClass, ...ctx, message, rolledBack }),
    );
  } catch {
  }
}
