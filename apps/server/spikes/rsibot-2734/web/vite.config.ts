import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";
import { themeScript } from "../node_modules/rsi-source/packages/ui/src/components/theme-switch.tsx";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "theme",
      transformIndexHtml: () => [
        { tag: "script", children: themeScript, injectTo: "head-prepend" },
      ],
    },
  ],
  resolve: { dedupe: ["react", "react-dom", "effect"] },
});
