// 听雨园 single-file package: vite build (tools/single/vite.single.config.mjs) -> one self-contained HTML.
//   node tools/single/build.mjs [--out film/single/听雨园.html]
// The HTML opens straight from disk (file://): no server, no network, no other files.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const av = process.argv.slice(2);
const OUT = path.resolve(ROOT, av.includes('--out') ? av[av.indexOf('--out') + 1] : 'film/single/听雨园.html');
const DIST = path.join(ROOT, 'film/single/dist');

if (!av.includes('--nobuild')) execSync('npx vite build -c tools/single/vite.single.config.mjs', { cwd: ROOT, stdio: 'inherit' });

let html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
const assets = fs.readdirSync(path.join(DIST, 'assets'));
const js = assets.filter((f) => f.endsWith('.js'));
if (js.length !== 1) throw new Error('expected one JS bundle, got ' + js.join(', '));
const other = assets.filter((f) => !f.endsWith('.js'));
if (other.length) throw new Error('unexpected extra assets (would not be inlined): ' + other.join(', '));

let code = fs.readFileSync(path.join(DIST, 'assets', js[0]), 'utf8');
// HTML parser safety: a literal </script or <!-- inside the inline module would end / confuse the script element.
// Both only ever occur inside JS strings / templates / regexes here, where "<\/" and "<\!" mean the same thing.
const nClose = (code.match(/<\/script/gi) || []).length, nCmt = (code.match(/<!--/g) || []).length;
code = code.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');

const tag = new RegExp(`<script type="module" crossorigin src="\\./assets/${js[0].replace(/[.]/g, '\\.')}"></script>`);
if (!tag.test(html)) throw new Error('module script tag not found in dist/index.html');
html = html.replace(tag, () => '');
// Content-Security-Policy (default ON, --nocsp = old): the BROWSER enforces that the page loads nothing from outside
// the file itself. Only inline code / styles and in-memory data: / blob: URLs (the inlined workers + audio worklet,
// generated textures, photo / video downloads) are allowed; every network fetch, font, image or media file is refused.
const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' data: blob:",
  "worker-src data: blob:",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src 'none'",
  "connect-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
if (!av.includes('--nocsp')) {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`;
  if (!/<meta charset="utf-8" \/>/i.test(html)) throw new Error('<meta charset> not found (CSP goes right after it)');
  html = html.replace(/(<meta charset="utf-8" \/>)/i, (m) => `${m}\n  ${meta}`);
  if (html.indexOf(meta) > html.search(/<script/i)) throw new Error('CSP meta must come before the first <script>');
}
// the bundle goes at the END of <body>: the loading screen is parsed and painted before 5 MB of script is parsed
// one-click tour layer (tools/single/tour.html): 入园游览 card after loading
const tour = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'tour.html'), 'utf8');
html = html.replace('</body>', () => `${tour}\n<script type="module">\n${code}\n</script>\n</body>`);
if (!html.includes('id="tyTour"')) throw new Error('tour layer not injected');
if (/src="\.?\/?assets\//.test(html) || /href="\.?\/?assets\//.test(html)) throw new Error('asset reference left in HTML');

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, html);
console.log(`wrote ${OUT}  ${(fs.statSync(OUT).size / 1048576).toFixed(2)} MB  (escaped </script x${nClose}, <!-- x${nCmt})`);
