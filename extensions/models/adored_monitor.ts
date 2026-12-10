/// <reference lib="deno.ns" />
/**
 * Monitors the live Adored deployment (HTTP health/latency) and reads user
 * signup & collection activity from the production Postgres database using a
 * connection string supplied from 1Password via swamp vault.
 *
 * @module
 */
import { z } from "npm:zod@4.3.6";
import postgres from "npm:postgres@3.4.9";

const GlobalArgsSchema = z.object({
  baseUrl: z.string().url().default("https://adored.kimberlygarmoe.com").describe(
    "Base URL of the Adored deployment to monitor",
  ),
});
type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const EndpointCheckSchema = z.object({
  path: z.string(),
  status: z.number().nullable(),
  ok: z.boolean(),
  latencyMs: z.number(),
  error: z.string().optional(),
});

const SiteCheckSchema = z.object({
  baseUrl: z.string(),
  checkedAt: z.iso.datetime(),
  ok: z.boolean(),
  latencyMs: z.number(),
  endpoints: z.array(EndpointCheckSchema),
});

const RecentUserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  emailVerified: z.boolean(),
  createdAt: z.string(),
  collectionCount: z.number(),
});

const SignupSummarySchema = z.object({
  checkedAt: z.iso.datetime(),
  totalUsers: z.number(),
  signupsLast24h: z.number(),
  signupsLast7d: z.number(),
  totalCollections: z.number(),
  totalItems: z.number(),
  recentUsers: z.array(RecentUserSchema),
});

type Ctx = {
  globalArgs: GlobalArgs;
  signal: AbortSignal;
  logger: { info: (msg: string, props?: Record<string, unknown>) => void };
  writeResource: (
    spec: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
};

export const MONITORED_PATHS = ["/login", "/tutorials/sort", "/api/auth/get-session"] as const;

export function buildEndpointUrl(baseUrl: string, path: string): string {
  return new URL(path, baseUrl).toString();
}

export async function probeEndpoint(
  baseUrl: string,
  path: string,
  signal: AbortSignal,
): Promise<z.infer<typeof EndpointCheckSchema>> {
  const url = buildEndpointUrl(baseUrl, path);
  const started = Date.now();
  try {
    const res = await fetch(url, { signal, redirect: "follow" });
    await res.body?.cancel();
    return {
      path,
      status: res.status,
      ok: res.status >= 200 && res.status < 400,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    return {
      path,
      status: null,
      ok: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export const model = {
  type: "@kagarmoe/adored-monitor",
  version: "2026.12.10.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    siteCheck: {
      description: "Live HTTP availability and latency check for Adored",
      schema: SiteCheckSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    signupSummary: {
      description: "User signup counts and recent user activity from Postgres",
      schema: SignupSummarySchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
  },
  methods: {
    checkSite: {
      description: "Probe public Adored endpoints (/login, /tutorials/sort, /api/auth/get-session)",
      arguments: z.object({}),
      execute: async (_args: Record<string, never>, context: Ctx) => {
        const started = Date.now();
        const endpoints = await Promise.all(
          MONITORED_PATHS.map((p) => probeEndpoint(context.globalArgs.baseUrl, p, context.signal)),
        );
        const ok = endpoints.every((e) => e.ok);
        const payload: z.infer<typeof SiteCheckSchema> = {
          baseUrl: context.globalArgs.baseUrl,
          checkedAt: new Date().toISOString(),
          ok,
          latencyMs: Date.now() - started,
          endpoints,
        };
        const handle = await context.writeResource("siteCheck", "current", payload);
        context.logger.info("Checked Adored site: ok={ok} ({latencyMs}ms)", {
          ok,
          latencyMs: payload.latencyMs,
        });
        return { dataHandles: [handle] };
      },
    },
    checkSignups: {
      description: "Query user signups and collection counts from Postgres (pass databaseUrl from 1Password vault)",
      arguments: z.object({
        databaseUrl: z.string().min(1).describe(
          "Postgres connection string — supply via ${{ vault.get('adored-1password', '...') }}",
        ),
        limit: z.number().int().min(1).max(100).default(25).describe(
          "Maximum number of recent users to include",
        ),
      }),
      execute: async (args: { databaseUrl: string; limit: number }, context: Ctx) => {
        const sql = postgres(args.databaseUrl, { max: 1, connect_timeout: 10 });
        try {
          const [counts] = await sql<
            Array<{
              total_users: number;
              signups_24h: number;
              signups_7d: number;
              total_collections: number;
              total_items: number;
            }>
          >`
            SELECT
              (SELECT count(*)::int FROM "user") AS total_users,
              (SELECT count(*)::int FROM "user" WHERE created_at >= now() - interval '24 hours') AS signups_24h,
              (SELECT count(*)::int FROM "user" WHERE created_at >= now() - interval '7 days') AS signups_7d,
              (SELECT count(*)::int FROM collections WHERE deleted_at IS NULL) AS total_collections,
              (SELECT count(*)::int FROM items WHERE deleted_at IS NULL) AS total_items
          `;

          const recentRows = await sql<
            Array<{
              id: string;
              name: string;
              email: string;
              email_verified: boolean;
              created_at: Date | string;
              collection_count: number;
            }>
          >`
            SELECT
              u.id,
              u.name,
              u.email,
              u.email_verified,
              u.created_at,
              count(c.id)::int AS collection_count
            FROM "user" u
            LEFT JOIN collections c ON c.owner_id = u.id AND c.deleted_at IS NULL
            GROUP BY u.id, u.name, u.email, u.email_verified, u.created_at
            ORDER BY u.created_at DESC
            LIMIT ${args.limit}
          `;

          const payload: z.infer<typeof SignupSummarySchema> = {
            checkedAt: new Date().toISOString(),
            totalUsers: counts?.total_users ?? 0,
            signupsLast24h: counts?.signups_24h ?? 0,
            signupsLast7d: counts?.signups_7d ?? 0,
            totalCollections: counts?.total_collections ?? 0,
            totalItems: counts?.total_items ?? 0,
            recentUsers: recentRows.map((row) => ({
              id: row.id,
              name: row.name,
              email: row.email,
              emailVerified: Boolean(row.email_verified),
              createdAt: row.created_at instanceof Date
                ? row.created_at.toISOString()
                : String(row.created_at),
              collectionCount: row.collection_count,
            })),
          };

          const handle = await context.writeResource("signupSummary", "current", payload);
          context.logger.info("Checked Adored signups: {totalUsers} total ({signupsLast7d} in 7d)", {
            totalUsers: payload.totalUsers,
            signupsLast7d: payload.signupsLast7d,
          });
          return { dataHandles: [handle] };
        } finally {
          await sql.end();
        }
      },
    },
  },
};
