// Zero-asset audit of the single-file build (static, no browser).
//   node tools/release/audit.mjs dist/tingyuyuan.html [--repo .] [--json dist/audit.json]
// FAILS (exit 1) when:
//   - the Content-Security-Policy <meta> is missing, not the first thing before any <script>, or allows any
//     network origin (http:, https:, ws:, *, 'self', a host name) in any directive, or connect-src is not 'none';
//   - any markup attribute (src / href / poster / srcset ...) or CSS url() points anywhere but data:;
//   - any data: URI carries a payload that is not JavaScript (an image, sound, font, model, binary ...);
//   - any base64 run of 512+ characters exists outside the inlined worker scripts (a smuggled texture / sound);
//   - with --repo: any file in the repository is binary (contains a NUL byte) or has a media / model / font extension.
// REPORTS (informational): byte breakdown, the network-capable APIs that exist in the bundled library code
// (the CSP makes them unable to reach anything), the largest numeric array literals (lookup tables).
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const av = process.argv.slice(2);
const opt = (k, d) => (av.includes('--' + k) ? av[av.indexOf('--' + k) + 1] : d);
const file = av.find((a, i) => !a.startsWith('--') && !(i > 0 && av[i - 1].startsWith('--')));
const fails = [], info = {};
const fail = (m) => fails.push(m);

if (file) {
  const html = fs.readFileSync(file, 'utf8');
  info.file = path.basename(file);
  info.bytes = Buffer.byteLength(html);

  // ---- split markup / <script> / <style>
  const scripts = [], styles = [];
  const markup = html
    .replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (m, body) => { scripts.push(body); return '<script></script>'; })
    .replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (m, body) => { styles.push(body); return '<style></style>'; });
  const sz = (a) => a.reduce((s, x) => s + Buffer.byteLength(x), 0);
  info.breakdown = { scriptBytes: sz(scripts), styleBytes: sz(styles), markupBytes: Buffer.byteLength(markup), scripts: scripts.length, styles: styles.length };
  if (/<script\b[^>]*\bsrc=/i.test(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (m) => m.slice(0, m.indexOf('>') + 1)))) fail('a <script src=...> exists');

  // ---- CSP
  const cm = markup.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  if (!cm) fail('no Content-Security-Policy <meta>');
  else {
    const csp = Object.fromEntries(cm[1].split(';').map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([k, ...v]) => [k, v]));
    info.csp = cm[1];
    if (html.indexOf(cm[0]) > html.search(/<script/i)) fail('CSP <meta> comes after a <script>');
    if ((csp['default-src'] || []).join(' ') !== "'none'") fail("CSP default-src is not 'none'");
    if ((csp['connect-src'] || []).join(' ') !== "'none'") fail("CSP connect-src is not 'none'");
    const OK = new Set(["'none'", "'unsafe-inline'", 'data:', 'blob:']);
    for (const [k, v] of Object.entries(csp)) for (const s of v) if (!OK.has(s)) fail(`CSP ${k} allows ${s}`);
  }

  // ---- markup attributes and CSS url()
  const refs = [];
  for (const m of markup.matchAll(/\b(src|href|poster|srcset|data|action|background|xlink:href)\s*=\s*"([^"]*)"/gi)) refs.push([m[1], m[2]]);
  for (const s of styles) for (const m of s.matchAll(/url\(\s*['"]?([^'")]*)/gi)) refs.push(['css url()', m[1]]);
  for (const s of styles) if (/@import/i.test(s)) fail('CSS @import present');
  info.markupRefs = refs;
  for (const [k, v] of refs) if (!/^data:/i.test(v) && v !== '#' && v !== '') fail(`markup ${k}="${v.slice(0, 80)}" is not a data: URL`);

  // ---- data: URIs anywhere (markup + code)
  const dataUris = [];
  for (const m of html.matchAll(/data:((?:text|image|audio|video|font|model|application|multipart)\/[a-z0-9.+-]+)?([;,])/gi)) {
    const type = (m[1] || '(none)').toLowerCase();
    // payload = what literally follows "data:type[;base64]," in the file (empty when the URL is built at run time from code)
    const after = html.slice(m.index + m[0].length, m.index + m[0].length + 600);
    const payload = after.replace(/^base64,/, '').match(/^[A-Za-z0-9+/=%._-]*/)[0].length;
    dataUris.push({ type, literalPayloadChars: payload });
  }
  const byType = {};
  for (const d of dataUris) { const t = byType[d.type] ||= { count: 0, maxLiteralPayload: 0 }; t.count++; t.maxLiteralPayload = Math.max(t.maxLiteralPayload, d.literalPayloadChars); }
  info.dataUris = byType;
  for (const d of dataUris) {
    const code = d.type === 'text/javascript' || d.type === 'application/javascript';
    if (!code && d.literalPayloadChars >= 64) fail(`data:${d.type} URI with a ${d.literalPayloadChars}+ char literal payload`);
  }

  // ---- long base64 runs (smuggled binary)
  const b64 = [...html.matchAll(/[A-Za-z0-9+/]{512,}={0,2}/g)].map((m) => m[0].length);
  info.base64Runs512 = b64.length;
  if (b64.length) fail(`${b64.length} base64-like runs of 512+ chars (largest ${Math.max(...b64)})`);

  // ---- informational: network-capable APIs in the bundled code (blocked by the CSP) and big numeric tables
  const api = {};
  for (const k of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon', 'importScripts', 'new Image(', 'new Audio(', 'new FontFace']) api[k] = html.split(k).length - 1;
  info.networkCapableApiMentions = api;
  // linear scan: runs of comma-separated number tokens (a regex with nested quantifiers backtracks for minutes on 5 MB)
  const arrays = [];
  for (let i = 0, n = 0; i <= html.length; i++) {
    const c = html.charCodeAt(i);
    const numChar = (c >= 48 && c <= 57) || c === 46 || c === 45 || c === 101 || c === 69 || c === 32 || c === 10;
    if (c === 44) n++;
    else if (!numChar) { if (n >= 256) arrays.push(n + 1); n = 0; }
  }
  arrays.sort((a, b) => b - a);
  info.numericArrayLiterals256 = { count: arrays.length, largest: arrays.slice(0, 5) };
}

// ---- repository files
const repo = opt('repo');
if (repo) {
  let list;
  try { list = execSync('git ls-files -z', { cwd: repo, encoding: 'utf8' }).split('\0').filter(Boolean); }
  catch { list = []; }
  if (!list.length) {   // not a git checkout: walk the tree
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => ['node_modules', '.git', 'dist', 'film'].includes(e.name) ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.relative(repo, path.join(d, e.name))]);
    list = walk(repo);
  }
  const MEDIA = /\.(png|jpe?g|gif|webp|avif|bmp|tga|tiff?|psd|exr|hdr|ktx2?|dds|basis|glb|gltf|bin|obj|fbx|usdz?|ply|stl|wav|mp3|ogg|flac|aac|m4a|opus|mp4|webm|mov|woff2?|ttf|otf|eot|wasm|zip|7z|rar|gz)$/i;
  const ext = {}, bad = [];
  for (const f of list) {
    const e = (path.extname(f) || path.basename(f)).toLowerCase();
    ext[e] = (ext[e] || 0) + 1;
    if (MEDIA.test(f)) bad.push(f + ' (media / model / font / archive extension)');
    else if (fs.readFileSync(path.join(repo, f)).includes(0)) bad.push(f + ' (binary: contains NUL bytes)');
  }
  info.repo = { files: list.length, byExtension: ext };
  for (const b of bad) fail('repo file ' + b);
}

if (!file && !repo) { console.error('usage: node tools/release/audit.mjs <file.html> [--repo DIR] [--json OUT]'); process.exit(2); }
const out = { pass: fails.length === 0, fails, ...info };
if (opt('json')) { fs.mkdirSync(path.dirname(path.resolve(opt('json'))), { recursive: true }); fs.writeFileSync(opt('json'), JSON.stringify(out, null, 1) + '\n'); }
console.log(JSON.stringify(out, null, 1));
console.log(fails.length ? `\nAUDIT FAILED (${fails.length})` : '\nAUDIT PASSED: zero external assets');
process.exit(fails.length ? 1 : 0);
