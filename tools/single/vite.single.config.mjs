// Single-file build of 听雨园 (file:// friendly): one JS bundle, workers + the audio worklet inlined as blobs.
// Run: node tools/single/build.mjs   (it calls vite build with this config, then inlines the bundle into one HTML)
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// new Worker(new URL('./x.js', import.meta.url), { ... })  ->  new __tyW0()   (vite ?worker&inline = blob worker)
// new URL('./x.worklet.js', import.meta.url).href           ->  blob URL of the raw worklet source
function inlineWorkers() {
  const WRE = /new\s+Worker\(\s*new\s+URL\(\s*(['"])([^'"]+)\1\s*,\s*import\.meta\.url\s*\)\s*(?:,\s*\{[^}]*\}\s*)?\)/g;
  const URE = /new\s+URL\(\s*(['"])([^'"]+\.worklet\.js)\1\s*,\s*import\.meta\.url\s*\)\.href/g;
  return {
    name: 'ty-inline-workers', enforce: 'pre',
    transform(code, id) {
      if (!/\.js$/.test(id.split('?')[0]) || id.includes('node_modules')) return null;
      if (!code.includes('import.meta.url')) return null;
      const imports = []; const seen = new Map();
      let out = code.replace(WRE, (m, q, rel) => {
        let v = seen.get(rel);
        if (!v) { v = `__tyW${seen.size}`; seen.set(rel, v); imports.push(`import ${v} from ${JSON.stringify(rel + '?worker&inline')};`); }
        return `new ${v}()`;
      });
      let k = 0;
      out = out.replace(URE, (m, q, rel) => {
        const v = `__tyWL${k++}`;
        // data: URL, not blob: — a blob URL minted by a file:// (null-origin) page fails audioWorklet.addModule
        imports.push(`import ${v}_src from ${JSON.stringify(rel + '?raw')}; const ${v} = 'data:text/javascript;base64,' + btoa(String.fromCharCode(...new TextEncoder().encode(${v}_src)));`);
        return v;
      });
      if (!imports.length) return null;
      if (out.includes('import.meta.url')) this.warn(`import.meta.url left in ${id}`);
      return { code: imports.join('\n') + '\n' + out, map: null };
    },
  };
}

export default defineConfig({
  root: ROOT,
  base: './',
  logLevel: 'info',
  plugins: [inlineWorkers()],
  worker: {
    format: 'iife',   // classic workers: a module worker from a blob URL fails to load in a file:// (null-origin) page
    plugins: () => [inlineWorkers()],
    rollupOptions: { output: { codeSplitting: false } },
  },
  build: {
    target: 'es2022',
    outDir: path.join(ROOT, 'film/single/dist'),
    emptyOutDir: true,
    modulePreload: false,
    assetsInlineLimit: 1e9,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 1e6,
    reportCompressedSize: false,
    minify: process.env.TY_MINIFY !== '0',
    rollupOptions: {
      input: path.join(ROOT, 'index.html'),
      output: { codeSplitting: false },
    },
  },
});
