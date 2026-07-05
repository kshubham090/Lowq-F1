import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import cesium from "vite-plugin-cesium";

export default defineConfig({
  plugins: [react(), cesium()],
  server: {
    proxy: {
      // All API calls go through the FastAPI backend in dev.
      "/api": "http://localhost:8000",
    },
  },
});
