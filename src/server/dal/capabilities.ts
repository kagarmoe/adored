
export type Role = "owner" | "curator";

export type Operation =
  | "collection:read"
  | "collection:manage"
  | "collection:purge"
  | "collection:audit"
  | "members:read"
  | "members:manage"
  | "invitations:read"
  | "invitations:manage"
  | "items:read"
  | "items:write"
  | "items:purge"
  | "photos:write"
  | "sessions:write"
  | "preferences:write";

export const CAPABILITIES: Record<Operation, Role> = {
  "collection:read": "curator",
  "members:read": "curator",
  "items:read": "curator",
  "items:write": "curator",
  "photos:write": "curator",
  "sessions:write": "curator",
  "preferences:write": "curator",
  "invitations:read": "owner",
  "collection:manage": "owner",
  "collection:purge": "owner",
  "collection:audit": "owner",
  "members:manage": "owner",
  "invitations:manage": "owner",
  "items:purge": "owner",
};

export function roleSatisfies(effective: Role, required: Role): boolean {
  return effective === "owner" || effective === required;
}

export function resolveEffectiveRole(
  collection: { ownerId: string },
  membership: { id: string } | null,
  userId: string,
): Role | null {
  if (collection.ownerId === userId) return "owner";
  if (membership) return "curator";
  return null;
}
