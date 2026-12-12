import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { getDb } from "@/lib/db";
import { env, previewTrustedOrigins } from "@/lib/env";
import { user, session, account, verification } from "@/lib/db/schema";

function isLoopbackBaseUrl(): boolean {
  const raw = process.env.BETTER_AUTH_URL ?? env.AUTH_URL;
  if (!raw) return false;
  try {
    const host = new URL(raw).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

export const auth = betterAuth({
  rateLimit: { enabled: !isLoopbackBaseUrl() },
  database: drizzleAdapter(getDb(), {
    provider: "pg",
    schema: {
      user,
      session,
      account,
      verification,
    },
  }),
  secret: process.env.BETTER_AUTH_SECRET ?? env.AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL ?? env.AUTH_URL,
  basePath: "/api/auth",
  trustedOrigins: previewTrustedOrigins(),
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
    },
  },
  plugins: [
    nextCookies(),
  ],
});
