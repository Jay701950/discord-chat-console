import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  root: "client",
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: {
      "/api": { target: "http://127.0.0.1:3000", changeOrigin: false },
      "/ws": { target: "ws://127.0.0.1:3000", ws: true, changeOrigin: false },
    },
  },
  build: {
    outDir: "../dist/public",
    emptyOutDir: true,
  },
  test: {
    root: ".",
    include: ["server/**/*.test.ts"],
  },
});
