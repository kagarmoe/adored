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
