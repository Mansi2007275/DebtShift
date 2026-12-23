import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// DEBTSHIFT_BASE is set by the Pages workflow to /<repo>/. Locally the site lives at /.
const base = process.env["DEBTSHIFT_BASE"] ?? "/";

export default defineConfig({
  base,
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // The local API checks the Host header, so the proxy must present itself as 127.0.0.1:4173.
      "/api": { target: "http://127.0.0.1:4173", changeOrigin: true },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
