export const queryFrom = (v: unknown): string => (typeof v === "string" ? v.trim().slice(0, 100) : "");
