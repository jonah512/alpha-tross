import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `npm run dev` serves the pages with live reload and takes the API from dev/server.py.
const backend = "http://localhost:3000";

export default defineConfig({
  plugins: [react()],
  build: { modulePreload: { polyfill: false } },
  server: { proxy: { "/api": backend, "/config.js": backend } },
});
