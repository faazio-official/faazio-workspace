import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    env: { VITE_GATEWAY_URL: "http://127.0.0.1:8080" },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      basic: path.resolve(__dirname, "./src/test/basicReporter.mjs"),
    },
  },
});
