import { defineConfig } from "vite";
import { resolve } from "path";

export default defineConfig({
  base: "/keycap-wall/",
  build: {
    target: "es2020",
    sourcemap: false,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        preview: resolve(__dirname, "preview/index.html"),
      },
    },
  },
});
