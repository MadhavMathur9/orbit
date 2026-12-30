import { defineConfig, type Plugin } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { attachGeminiMiddleware } from "./server/gemini-handler.mjs";

function orbitApiPlugin(): Plugin {
  return {
    name: "orbit-api",
    configureServer(server) {
      attachGeminiMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachGeminiMiddleware(server.middlewares);
    },
    renderChunk(code) {
      // Strip Excalidraw's unused upstream public Firebase demo config string
      if (code.includes("AIzaSyAd15pYlMci")) {
        return code.replace(/AIzaSy[A-Za-z0-9_-]{20,}/g, "");
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [tailwindcss(), orbitApiPlugin()],
  define: {
    "process.env.IS_PREACT": JSON.stringify("false"),
  },
  server: {
    host: "127.0.0.1",
    port: 4173,
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
  },
  build: {
    target: "es2022",
    outDir: "dist",
    sourcemap: false,
    modulePreload: {
      resolveDependencies(_filename, deps) {
        return deps.filter(
          (d) => !d.includes("excalidraw") && !d.includes("importers") && !d.includes("pdf")
        );
      },
    },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/@excalidraw")) return "excalidraw-vendor";
          if (id.includes("node_modules/@tiptap") || id.includes("node_modules/prosemirror")) {
            return "tiptap-vendor";
          }
          if (id.includes("node_modules/yjs") || id.includes("node_modules/y-indexeddb")) {
            return "yjs-vendor";
          }
          if (
            id.includes("node_modules/pdfjs-dist") ||
            id.includes("node_modules/mammoth") ||
            id.includes("node_modules/jszip")
          ) {
            return "importers-vendor";
          }
          if (id.includes("node_modules/react") || id.includes("node_modules/react-dom")) {
            return "react-vendor";
          }
        },
      },
    },
  },
});
