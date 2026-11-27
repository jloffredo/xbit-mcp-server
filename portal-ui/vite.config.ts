import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  // The origin of a running `npm run dev:http`. It must match that server's
  // PUBLIC_BASE_URL, because the proxy sends it as Host and Origin (H7).
  const api = new URL(
    loadEnv(mode, ".", "PORTAL_DEV_").PORTAL_DEV_API ?? "http://localhost:3000",
  );

  return {
    plugins: [react()],
    build: {
      // U13: nothing the U12 CSP would block. No inline module-preload
      // helper, no data: assets, and one CSS file.
      modulePreload: { polyfill: false },
      assetsInlineLimit: 0,
      cssCodeSplit: false,
    },
    server: {
      proxy: {
        "/api": {
          target: api.origin,
          changeOrigin: true, // Host
          headers: { origin: api.origin },
        },
      },
    },
  };
});
