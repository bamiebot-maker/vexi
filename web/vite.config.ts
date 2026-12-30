import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// Server-side only: VEXI_WEBHOOK_SECRET never uses the VITE_ prefix, so it is
// injected by the dev/preview proxy and never exposed to browser code.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "");
  const backendUrl = env.VEXI_BACKEND_URL || "http://127.0.0.1:4300";
  const webhookSecret = env.VEXI_WEBHOOK_SECRET || "";

  const proxy = {
    "/api": {
      target: backendUrl,
      changeOrigin: true,
      configure(proxyServer: { on: (event: string, fn: (proxyReq: { setHeader: (name: string, value: string) => void }) => void) => void }) {
        proxyServer.on("proxyReq", (proxyReq) => {
          if (webhookSecret) proxyReq.setHeader("x-vexi-webhook-secret", webhookSecret);
        });
      },
    },
  };

  return {
    plugins: [react()],
    server: {
      port: 5180,
      strictPort: true,
      proxy,
    },
    preview: {
      port: 4180,
      strictPort: true,
      proxy,
    },
  };
});
