import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { swampApp } from "./.swamp-platform/app-sdk/vite.ts";

export default defineConfig({
  plugins: [react(), tailwindcss(), swampApp()],
});
