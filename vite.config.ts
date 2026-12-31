import { defineConfig } from "vite";

export default defineConfig({
  base: "/keycap-wall/",
  build: {
    target: "es2020",
    sourcemap: false,
  },
});
