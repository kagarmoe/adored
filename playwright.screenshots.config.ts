import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

export default defineConfig({
  ...base,
  testMatch: ["**/auth.setup.ts", "**/screenshots/capture.ts"],
  reporter: [["list"]],
  timeout: 120_000,
  projects: base.projects!.filter((p) => ["setup", "tablet", "phone"].includes(p.name!)),
});
