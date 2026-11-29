import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

function minifyGlsl() {
  const GLSL_HINT = /\b(uniform|varying|attribute|gl_FragColor|gl_Position|void\s+main|vec[234]|mat[234]|sampler2D)\b/;
  const TPL_RE = /`([^`\\]*(?:\\.[^`\\]*)*)`/g;
  return {
    name: 'ty-minify-glsl',
    enforce: 'post',
    transform(code, id) {
      if (!/\.js$/.test(id.split('?')[0]) || id.includes('node_modules')) return null;
      if (!GLSL_HINT.test(code)) return null;
      const out = code.replace(TPL_RE, (full, body) => {
        if (body.length < 180 || !GLSL_HINT.test(body)) return full;
        if (body.includes('${')) return full;
        let s = body
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/[^\n]*/g, '')
          .replace(/^[ \t]+/gm, '')
          .replace(/[ \t]+$/gm, '')
          .replace(/\n{2,}/g, '\n');
        return '`' + s + '`';
      });
      return out === code ? null : { code: out, map: null };
    },
  };
}

export default defineConfig({
  root: ROOT,
  base: './',
  publicDir: 'public',
  plugins: [minifyGlsl()],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    outDir: path.join(ROOT, 'dist_portable'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      input: path.join(ROOT, 'index.html'),
    },
  },
});
