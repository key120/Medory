import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    // dev 时把 /api 代理到本地 Worker，模拟同域
    proxy: {
      "/api": "http://localhost:8787",
    },
  },
});
