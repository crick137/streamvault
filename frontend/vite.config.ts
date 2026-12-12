import path from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vitest/config";
import { nodePolyfills } from "vite-plugin-node-polyfills";

const root = path.dirname(fileURLToPath(import.meta.url));
// One copy of Mesh, the one the off-chain library was built against.
const mesh = path.resolve(root, "../off-chain/node_modules");
// Mesh lives outside this package. The polyfill plugin injects bare shim
// imports into those files, and Node would not look in frontend/node_modules.
const polyfills = path.join(root, "node_modules/vite-plugin-node-polyfills/shims");

const shimIds: Record<string, string> = {
  "vite-plugin-node-polyfills/shims/buffer": path.join(polyfills, "buffer/dist/index.js"),
  "vite-plugin-node-polyfills/shims/global": path.join(polyfills, "global/dist/index.js"),
  "vite-plugin-node-polyfills/shims/process": path.join(polyfills, "process/dist/index.js"),
};

/** Mesh is outside this package, so the polyfill shims do not resolve on their own. */
function resolvePolyfillShims(): Plugin {
  return {
    name: "streamvault-polyfill-shims",
    enforce: "pre",
    resolveId(id) {
      return shimIds[id] ?? null;
    },
  };
}

export default defineConfig({
  plugins: [
    resolvePolyfillShims(),
    react(),
    nodePolyfills({
      globals: { Buffer: true, global: true, process: true },
      include: ["buffer", "crypto", "process", "stream", "util"],
    }),
  ],
  resolve: {
    alias: {
      "@meshsdk/core": path.join(mesh, "@meshsdk/core"),
      "@meshsdk/core-cst": path.join(mesh, "@meshsdk/core-cst"),
      "@meshsdk/common": path.join(mesh, "@meshsdk/common"),
      "@meshsdk/transaction": path.join(mesh, "@meshsdk/transaction"),
      "@meshsdk/provider": path.join(mesh, "@meshsdk/provider"),
      "@meshsdk/wallet": path.join(mesh, "@meshsdk/wallet"),
      "@contracts-library/meshjs": path.join(mesh, "@contracts-library/meshjs"),
      "vite-plugin-node-polyfills/shims/buffer": path.join(polyfills, "buffer/dist/index.js"),
      "vite-plugin-node-polyfills/shims/global": path.join(polyfills, "global/dist/index.js"),
      "vite-plugin-node-polyfills/shims/process": path.join(polyfills, "process/dist/index.js"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    fs: { allow: [path.resolve(root, "..")] },
  },
  preview: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
