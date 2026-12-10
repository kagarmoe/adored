import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GoogleAnalytics } from "@/components/analytics/google-analytics";

// Google Analytics through Tag Manager: the same container (GTM-WMQCM997) as kimberlygarmoe.com.
const source = fs.readFileSync(
  path.join(process.cwd(), "src/components/analytics/google-analytics.tsx"),
  "utf8",
);

describe("Google Analytics & Tag Manager", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("loads Google Tag Manager with container id GTM-WMQCM997", () => {
    expect(source).toContain("https://www.googletagmanager.com/gtm.js?id=GTM-WMQCM997");
  });

  it("initializes dataLayer and gtag", () => {
    expect(source).toContain("window.dataLayer = window.dataLayer || [];");
    expect(source).toContain("function gtag(){dataLayer.push(arguments);}");
    expect(source).toContain("gtag('js', new Date());");
  });

  it("renders in the Vercel production environment", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    expect(GoogleAnalytics()).not.toBeNull();
  });

  // Dev servers, preview deploys and e2e runs must not count as GA traffic.
  it.each([["preview"], ["development"], [""]])(
    "renders nothing when VERCEL_ENV is %j",
    (env) => {
      vi.stubEnv("VERCEL_ENV", env);
      expect(GoogleAnalytics()).toBeNull();
    },
  );

  it("is mounted in the root layout", () => {
    const layout = fs.readFileSync(path.join(process.cwd(), "src/app/layout.tsx"), "utf8");
    expect(layout).toContain("<GoogleAnalytics />");
    expect(layout).not.toContain("googletagmanager.com");
  });
});
