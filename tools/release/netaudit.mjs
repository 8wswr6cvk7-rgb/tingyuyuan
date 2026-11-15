// Runtime zero-asset audit: open the single file in a real Chrome / Edge with the network CUT OFF and log every request.
//   node tools/release/netaudit.mjs dist/tingyuyuan.html [--chrome PATH] [--tour 60] [--shot out.png] [--json out.json]
//                                   [--headless] [--until 900]
// - the browser gets a dead proxy + a host resolver that resolves nothing: nothing outside the machine is reachable;
// - every request of the page AND of its workers is recorded through the DevTools protocol (Network domain);
// - every Content-Security-Policy violation is recorded (a violation = the page tried to load something it may not);
// - waits for the scene to finish building (window.__ready), optionally clicks 「入园游览」 and lets the tour run N seconds,
//   then takes a screenshot (proof that it rendered without anything else).
// PASS = the only request outside memory is the HTML file itself, no CSP violation, no failed load, the scene is ready.
// A visible window by default (that is how people open it). Needs a WebGL2 GPU; first load takes 1-4 minutes.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const av = process.argv.slice(2);
const opt = (k, d) => (av.includes('--' + k) ? av[av.indexOf('--' + k) + 1] : d);
const file = path.resolve(av.find((a, i) => !a.startsWith('--') && !(i > 0 && av[i - 1].startsWith('--'))) || 'dist/tingyuyuan.html');
const pageUrl = pathToFileURL(file).href;

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  path.join(os.homedir(), 'AppData/Local/Google/Chrome/Application/chrome.exe'),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
];
const exe = opt('chrome') || CANDIDATES.find((p) => p && fs.existsSync(p));
if (!exe) { console.error('no Chrome / Edge found: pass --chrome PATH'); process.exit(2); }

const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'tyy-netaudit-'));
const browser = await puppeteer.launch({
  executablePath: exe, headless: av.includes('--headless'), userDataDir: prof, defaultViewport: null, pipe: true,
  args: [
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--window-size=1600,900',
    // network cut-off: every host name resolves to nothing and every connection goes to a dead proxy port
    '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-domain-reliability',
  ],
});

const requests = [], violations = [], consoleErrors = [];
const t0 = Date.now();
const sec = () => +((Date.now() - t0) / 1000).toFixed(1);
const watch = async (client, who) => {
  client.on('Network.requestWillBeSent', (e) => requests.push({ t: sec(), who, type: e.type || '', url: e.request.url.slice(0, 160) }));
  client.on('Network.loadingFailed', (e) => { if (!e.canceled) requests.push({ t: sec(), who, failed: e.errorText, blocked: e.blockedReason || '', id: e.requestId }); });
  await client.send('Network.enable').catch((err) => consoleErrors.push(`${who}: Network.enable failed: ${err.message}`));
};
let out;
try {
  const page = (await browser.pages())[0] || (await browser.newPage());
  page.on('workercreated', (w) => { watch(w.client, 'worker ' + w.url().slice(0, 40)).catch(() => {}); });
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + String(e).slice(0, 300)));
  await watch(await page.createCDPSession(), 'page');
  await page.evaluateOnNewDocument(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__cspViolations.push({ directive: e.effectiveDirective, blocked: String(e.blockedURI).slice(0, 160), source: e.sourceFile ? e.sourceFile.slice(-60) + ':' + e.lineNumber : '' }));
  });
  // proof the cut-off works: this page cannot reach the internet at all
  const probe = await (async () => { try { await page.goto('https://example.com/', { timeout: 15000 }); return 'REACHED (network NOT cut off)'; } catch (e) { return 'unreachable: ' + e.message.split('\n')[0].slice(0, 80); } })();
  requests.length = 0;

  await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 0 });
  const until = +opt('until', 900) * 1000;
  let ready = false;
  while (Date.now() - t0 < until) {
    ready = await page.evaluate(() => !!window.__ready).catch(() => false);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const readySec = sec();
  const tour = +opt('tour', 0);
  let toured = false;
  if (ready && tour > 0) {
    await page.waitForSelector('#tyGo', { visible: true, timeout: 30000 }).then(() => page.click('#tyGo')).then(() => { toured = true; }).catch(() => {});
    await new Promise((r) => setTimeout(r, tour * 1000));
  }
  const pageState = await page.evaluate(() => ({
    csp: window.__cspViolations,
    gl: (() => { try { const g = window.__ctx?.renderer?.getContext(); const d = g?.getExtension('WEBGL_debug_renderer_info'); return d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : ''; } catch { return ''; } })(),
    resources: performance.getEntriesByType('resource').map((r) => r.name.slice(0, 160)),
  }));
  violations.push(...pageState.csp);
  if (opt('shot')) await page.screenshot({ path: opt('shot') });

  const scheme = (u) => (u.match(/^([a-z-]+):/i) || [, '?'])[1].toLowerCase();
  const sent = requests.filter((r) => r.url);
  const external = sent.filter((r) => !(r.url === pageUrl || r.url.startsWith(pageUrl + '?') || ['data', 'blob'].includes(scheme(r.url))));
  const failed = requests.filter((r) => r.failed);
  const byScheme = {};
  for (const r of sent) byScheme[scheme(r.url)] = (byScheme[scheme(r.url)] || 0) + 1;
  out = {
    pass: ready && !external.length && !violations.length && !failed.length && !pageState.resources.some((u) => !/^(data|blob):/.test(u)),
    file: path.basename(file), browser: (await browser.version()), gpu: pageState.gl, networkProbe: probe,
    sceneReady: ready, readySec, touredSec: toured ? tour : 0,
    requestsByScheme: byScheme, externalRequests: external, failedLoads: failed, cspViolations: violations,
    performanceResourceEntries: pageState.resources, consoleErrors: consoleErrors.slice(0, 30),
    requests: sent.slice(0, 200),
  };
} finally {
  await browser.close().catch(() => {});
  fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
}
if (opt('json')) { fs.mkdirSync(path.dirname(path.resolve(opt('json'))), { recursive: true }); fs.writeFileSync(opt('json'), JSON.stringify(out, null, 1) + '\n'); }
console.log(JSON.stringify({ ...out, requests: `${out.requests.length} (see --json)` }, null, 1));
console.log(out.pass ? '\nNETWORK AUDIT PASSED: the scene built and ran with nothing but the HTML file' : '\nNETWORK AUDIT FAILED');
process.exit(out.pass ? 0 : 1);
