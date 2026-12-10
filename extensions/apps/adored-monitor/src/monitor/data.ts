export interface EndpointCheck {
  path: string;
  status: number | null;
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export interface SiteCheck {
  baseUrl: string;
  checkedAt: string;
  ok: boolean;
  latencyMs: number;
  endpoints: EndpointCheck[];
}

export interface RecentUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  createdAt: string;
  collectionCount: number;
}

export interface SignupSummary {
  checkedAt: string;
  totalUsers: number;
  signupsLast24h: number;
  signupsLast7d: number;
  totalCollections: number;
  totalItems: number;
  recentUsers: RecentUser[];
}

export interface LinkAudit {
  checkedAt?: string;
  crawledAt?: string;
  pagesCrawled: number;
  targetsChecked: number;
  brokenCount: number;
}

export interface DeploymentInfo {
  readyState?: string;
  target?: string;
  meta?: { githubCommitRef?: string };
}

export interface QueryResultItem {
  specName?: string;
  name?: string;
  modelName?: string;
  content?: Record<string, unknown>;
}

export function extractLatestBySpec<T>(
  results: QueryResultItem[] | undefined,
  modelName: string,
  specName: string,
): T | null {
  if (!results) return null;
  const match = results.find(
    (r) => r.modelName === modelName && r.specName === specName && r.content,
  );
  return (match?.content as T | undefined) ?? null;
}

export function formatRelativeDate(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleString();
}

export const DEFAULT_OWNER_EMAIL = "kagarmoe@gmail.com";

export function countOtherUsers(
  users: RecentUser[],
  ownerEmail: string = DEFAULT_OWNER_EMAIL,
): number {
  const normalized = ownerEmail.trim().toLowerCase();
  return users.filter((u) => u.email.trim().toLowerCase() !== normalized).length;
}

export function filterUsers(
  users: RecentUser[],
  options: {
    onlyOthers?: boolean;
    ownerEmail?: string;
    search?: string;
  } = {},
): RecentUser[] {
  const owner = (options.ownerEmail ?? DEFAULT_OWNER_EMAIL).trim().toLowerCase();
  const query = (options.search ?? "").trim().toLowerCase();

  return users.filter((u) => {
    if (options.onlyOthers && u.email.trim().toLowerCase() === owner) {
      return false;
    }
    if (query) {
      return (
        u.name.toLowerCase().includes(query) ||
        u.email.toLowerCase().includes(query)
      );
    }
    return true;
  });
}
