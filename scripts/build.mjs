import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(rootDir, "dist");

const browserProcessShim = {
  "process.env.NODE_ENV": JSON.stringify("production"),
  "process.env": JSON.stringify({}),
  global: "globalThis"
};

async function runBuild() {
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });

  console.log("[build] 1/3 Building MV3 Service Worker (background.js)...");
  await build({
    configFile: false,
    root: rootDir,
    define: browserProcessShim,
    esbuild: {
      legalComments: "none",
      drop: ["debugger"]
    },
    resolve: {
      conditions: ["browser", "worker", "module", "import", "default"],
      alias: {
        "node:async_hooks": path.join(rootDir, "src/shims/empty-async-hooks.ts"),
        async_hooks: path.join(rootDir, "src/shims/empty-async-hooks.ts")
      }
    },
    build: {
      outDir: distDir,
      emptyOutDir: false,
      target: "es2022",
      sourcemap: false,
      minify: "esbuild",
      lib: {
        entry: path.join(rootDir, "src/background/index.ts"),
        formats: ["es"],
        fileName: () => "background.js"
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true
        }
      }
    }
  });

  console.log("[build] 2/3 Building Content Script (content.js IIFE)...");
  await build({
    configFile: false,
    root: rootDir,
    define: browserProcessShim,
    esbuild: {
      legalComments: "none",
      drop: ["debugger"]
    },
    build: {
      outDir: distDir,
      emptyOutDir: false,
      target: "es2022",
      sourcemap: false,
      minify: "esbuild",
      lib: {
        entry: path.join(rootDir, "src/content/index.ts"),
        name: "MaterialsAgentsContent",
        formats: ["iife"],
        fileName: () => "content.js"
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true
        }
      }
    }
  });

  console.log("[build] 3/3 Building Options Page (options.js + options.html)...");
  await build({
    configFile: false,
    root: rootDir,
    define: browserProcessShim,
    esbuild: {
      legalComments: "none",
      drop: ["debugger"]
    },
    build: {
      outDir: distDir,
      emptyOutDir: false,
      target: "es2022",
      sourcemap: false,
      minify: "esbuild",
      lib: {
        entry: path.join(rootDir, "src/options/options.ts"),
        formats: ["es"],
        fileName: () => "options.js"
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true
        }
      }
    }
  });

  fs.copyFileSync(path.join(rootDir, "src/options/options.html"), path.join(distDir, "options.html"));
  fs.copyFileSync(path.join(rootDir, "src/offscreen/offscreen.html"), path.join(distDir, "offscreen.html"));
  fs.copyFileSync(path.join(rootDir, "src/offscreen/offscreen.js"), path.join(distDir, "offscreen.js"));
  fs.copyFileSync(path.join(rootDir, "manifest.json"), path.join(distDir, "manifest.json"));
  fs.cpSync(path.join(rootDir, "prompts"), path.join(distDir, "prompts"), {
    recursive: true,
    filter: (src) => path.basename(src).toLowerCase() !== "readme.md"
  });
  fs.cpSync(path.join(rootDir, "icons"), path.join(distDir, "icons"), {
    recursive: true,
    filter: (src) => !/^logo\.(?:svg|png)$/i.test(path.basename(src))
  });

  const files = fs.readdirSync(distDir).map((f) => {
    const full = path.join(distDir, f);
    const stat = fs.statSync(full);
    return stat.isDirectory() ? `${f}/` : `${f} (${(stat.size / 1024).toFixed(1)} KB)`;
  });
  console.log("[build] Done! dist/ entries:", files.join(", "));
}

runBuild().catch((error) => {
  console.error("[build] Failed:", error);
  process.exit(1);
});
