export function isUniqueViolation(error: unknown, constraint: string): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 4; depth++) {
    const pg = e as { code?: string; constraint_name?: string; message?: string; cause?: unknown };
    if (pg.code === "23505") {
      if (pg.constraint_name) return pg.constraint_name === constraint;
      return (pg.message ?? "").includes(constraint);
    }
    e = pg.cause;
  }
  return false;
}
