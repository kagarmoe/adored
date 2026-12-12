import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),

  DATABASE_URL: z.string().url("DATABASE_URL must be a valid URL"),

  AUTH_URL: z.string().url("AUTH_URL must be a valid URL"),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),

  BETTER_AUTH_SECRET: z.string().optional(),
  BETTER_AUTH_URL: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),

  EMAIL_FROM: z.string().email("EMAIL_FROM must be a valid email").default("noreply@kimberlygarmoe.com"),
  EMAIL_SERVER_HOST: z.string().default("localhost"),
  EMAIL_SERVER_PORT: z.coerce.number().default(1025),
  EMAIL_SERVER_USER: z.string().optional(),
  EMAIL_SERVER_PASSWORD: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),

  BLOB_READ_WRITE_TOKEN: z.string().optional(),

  VERCEL_ENV: z.enum(["production", "preview", "development"]).optional(),
  VERCEL_URL: z.string().optional(),
  VERCEL_BRANCH_URL: z.string().optional(),
});

type EnvConfig = z.infer<typeof envSchema>;

let envConfig: EnvConfig | null = null;

function validateEnv(): EnvConfig {
  if (envConfig) return envConfig;

  const env = process.env;

  const resolvedAuthUrl =
    env.AUTH_URL ?? (env.VERCEL_URL ? `https://${env.VERCEL_URL}` : undefined);

  try {
    envConfig = envSchema.parse({
      NODE_ENV: env.NODE_ENV,
      DATABASE_URL: env.DATABASE_URL,
      AUTH_URL: resolvedAuthUrl,
      AUTH_SECRET: env.AUTH_SECRET,
      BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
      BETTER_AUTH_URL: env.BETTER_AUTH_URL,
      GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET,
      EMAIL_FROM: env.EMAIL_FROM,
      EMAIL_SERVER_HOST: env.EMAIL_SERVER_HOST,
      EMAIL_SERVER_PORT: env.EMAIL_SERVER_PORT,
      EMAIL_SERVER_USER: env.EMAIL_SERVER_USER,
      EMAIL_SERVER_PASSWORD: env.EMAIL_SERVER_PASSWORD,
      RESEND_API_KEY: env.RESEND_API_KEY,
      BLOB_READ_WRITE_TOKEN: env.BLOB_READ_WRITE_TOKEN,
      VERCEL_ENV: env.VERCEL_ENV,
      VERCEL_URL: env.VERCEL_URL,
      VERCEL_BRANCH_URL: env.VERCEL_BRANCH_URL,
    });

    if (process.env.VERCEL && envConfig.AUTH_URL.startsWith("http://")) {
      console.warn(
        "[env] WARNING: VERCEL is set but AUTH_URL is http:// — better-auth " +
          "will write Secure cookies the browser drops over http, breaking " +
          "auth (redirects to /login). Remove VERCEL from your local env (do " +
          "not keep Vercel system vars in .env.local).",
      );
    }

    return envConfig;
  } catch (error) {
    if (error instanceof z.ZodError) {
      const missingVars = error.issues
        .map(e => `${e.path.join('.')}: ${e.message}`)
        .join('\n');
      throw new Error(`Environment validation failed:\n${missingVars}`);
    }
    throw error;
  }
}

export const env = new Proxy({} as EnvConfig, {
  get: (_target, prop: string | symbol) => {
    const config = validateEnv();
    return config[prop as keyof EnvConfig];
  },
}) as EnvConfig;

if (typeof window === "undefined" && process.env.NODE_ENV === "production") {
  validateEnv();
}

export function previewTrustedOrigins(): string[] {
  const config = validateEnv();
  if (config.VERCEL_ENV !== "preview") return [];

  return [config.VERCEL_URL, config.VERCEL_BRANCH_URL]
    .filter((host): host is string => Boolean(host) && !/[*?]/.test(host as string))
    .map(host => `https://${host}`);
}
