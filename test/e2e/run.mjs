// End-to-end check of the unpacked extension in a real, headless browser.
//
//   npm run test:e2e                      (Brave, or BROWSER=/path/to/chromium)
//
// Needs a Bee node on http://localhost:1633 and internet access: it resolves
// real ENS names (meinhard.eth, ethonswarm.eth, vitalik.eth) and visits real
// web proxies. Set SHOTS=/some/dir to keep screenshots of the extension pages.
// A snap-packaged browser cannot see /tmp; give it a profile location it can
// reach, e.g. BROWSER=chromium PROFILE_BASE=$HOME/snap/chromium/common

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookupContenthash } from '../../extension/lib/ens.js';
import { cidToRef } from '../../extension/lib/target.js';
import { DEFAULTS } from '../../extension/lib/settings.js';

const EXTENSION_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../extension');
const BROWSER = process.env.BROWSER ?? 'brave-browser';
const BEE = 'http://localhost:1633';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// What the two test sites currently point at (their owners may republish them).
const refOf = async (name) => (await lookupContenthash(name, DEFAULTS.rpcUrls)).hash;
const MEINHARD_REF = await refOf('meinhard.eth');
const ETHONSWARM_REF = await refOf('ethonswarm.eth');

/** A reference as the Swarm manifest CID that <cid>.bzz.link takes. */
function refToCid(ref) {
  const bytes = [1, 0xfa, 1, 0x1b, 0x20, ...ref.match(/../g).map((pair) => parseInt(pair, 16))];
  let bits = bytes.map((byte) => byte.toString(2).padStart(8, '0')).join('');
  bits = bits.padEnd(Math.ceil(bits.length / 5) * 5, '0');
  return 'b' + bits.match(/.{5}/g).map((group) => 'abcdefghijklmnopqrstuvwxyz234567'[parseInt(group, 2)]).join('');
}
const MEINHARD_CID = refToCid(MEINHARD_REF);
if (cidToRef(MEINHARD_CID) !== MEINHARD_REF) throw new Error('CID round trip failed');

// Chrome derives an unpacked extension's id from its absolute path.
const EXTENSION_ID = [...createHash('sha256').update(EXTENSION_DIR).digest().subarray(0, 16)]
  .map((byte) => String.fromCharCode(97 + (byte >> 4)) + String.fromCharCode(97 + (byte & 15)))
  .join('');
const page = (file) => `chrome-extension://${EXTENSION_ID}/${file}`;

// ------------------------------------------------------------- local pages

const server = createServer((request, response) => {
  response.setHeader('content-type', 'text/html; charset=utf-8');
  if (request.url.startsWith('/search')) return response.end('<title>Search results</title><p>pretend search engine</p>');
  response.end(`<title>Links</title>
    <p><a id="bzz" href="bzz://meinhard.eth/">bzz link</a></p>
    <p><a id="limo" href="https://ethonswarm.eth.limo/#/settings">proxy link</a></p>`);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const LOCAL = `http://127.0.0.1:${server.address().port}`;

// ------------------------------------------------------------------ browser

const profile = mkdtempSync(join(process.env.PROFILE_BASE ?? tmpdir(), 'swarm-bee-redirect-'));
// Brave only: its own ENS setting (brave://settings/web3). 0 = ask (default), 1 = disabled, 3 = enabled.
if (process.env.BRAVE_ENS) {
  writeFileSync(join(profile, 'Local State'), JSON.stringify({ brave: { ens: { resolve_method: Number(process.env.BRAVE_ENS) } } }));
}
const browser = spawn(
  BROWSER,
  [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    `--load-extension=${EXTENSION_DIR}`,
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=900,700',
    'about:blank',
  ],
  // Own process group: the command may be a wrapper script, and the real browser must go too.
  { stdio: 'ignore', detached: true },
);
const browserGone = new Promise((done) => browser.once('exit', done));

/** Asks the browser to quit, then makes sure nothing of it is left running. */
async function closeBrowser() {
  await Promise.race([send('Browser.close').catch(() => {}), sleep(2000)]);
  await Promise.race([browserGone, sleep(3000)]);
  try {
    process.kill(-browser.pid, 'SIGKILL');
  } catch {
    // the whole group has already exited
  }
}

const portFile = join(profile, 'DevToolsActivePort');
for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n');
const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
await new Promise((done, fail) => {
  socket.onopen = done;
  socket.onerror = fail;
});

let nextId = 0;
const waiting = new Map();
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  const entry = waiting.get(message.id);
  if (!entry) return;
  waiting.delete(message.id);
  if (message.error) entry.fail(new Error(`${entry.method}: ${message.error.message}`));
  else entry.done(message.result);
};
const send = (method, params = {}, sessionId) =>
  new Promise((done, fail) => {
    const id = ++nextId;
    waiting.set(id, { done, fail, method });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });

async function openTab(url = 'about:blank') {
  const { targetId } = await send('Target.createTarget', { url });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  return { targetId, sessionId };
}
const info = async (tab) => (await send('Target.getTargetInfo', { targetId: tab.targetId })).targetInfo;
const go = (tab, url, transitionType) => send('Page.navigate', { url, ...(transitionType && { transitionType }) }, tab.sessionId);

async function evaluate(tab, expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, tab.sessionId);
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

/** Waits until the tab's URL and title satisfy `test`; returns them, or the last state seen on timeout. */
async function settle(tab, test, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  let state;
  do {
    const { url, title } = await info(tab);
    state = { url, title, ok: test({ url, title }) };
    if (state.ok) {
      await sleep(400); // must still hold once things calm down
      const again = await info(tab);
      if (test(again)) return { url: again.url, title: again.title, ok: true };
    }
    await sleep(150);
  } while (Date.now() < deadline);
  return state;
}

async function clickLink(tab, selector) {
  const { x, y } = await evaluate(tab, `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, tab.sessionId);
}
const pressButton = (tab, label) =>
  evaluate(tab, `[...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);

let shot = 0;
async function screenshot(tab, name) {
  if (!process.env.SHOTS) return;
  const { data } = await send('Page.captureScreenshot', { format: 'png' }, tab.sessionId);
  writeFileSync(join(process.env.SHOTS, `${String(++shot).padStart(2, '0')}-${name}.png`), Buffer.from(data, 'base64'));
}

// -------------------------------------------------------------- test helpers

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? '✔' : '✖'} ${name}${ok ? '' : `\n    ${detail}`}`);
}
const describe = (state) => `ended at ${state.url} ("${state.title}")`;
const atBee = (id, rest = '/') => ({ url }) => url === `${BEE}/bzz/${id}${rest}`;
const isAsk = ({ title }) => title === 'Replace proxy links with direct Bee calls?';

const admin = await openTab();
for (let i = 0; i < 50; i++) {
  await go(admin, page('options.html'));
  if ((await settle(admin, ({ title }) => title === 'Swarm Bee Redirect options', 1000)).ok) break;
}
const inExtension = (expression) => evaluate(admin, expression);

/** Fresh settings (plus `overrides`), no session state, rules in sync. */
async function reset(overrides = {}) {
  await inExtension(`(async () => {
    await chrome.storage.local.clear();
    await chrome.storage.session.clear();
    await chrome.storage.local.set(${JSON.stringify(overrides)});
    const stale = (await chrome.declarativeNetRequest.getSessionRules()).map((rule) => rule.id);
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: stale });
    await (await import('./lib/rules.js')).syncRules();
  })()`);
}

async function scenario(name, run) {
  const tab = await openTab();
  try {
    await run(tab);
  } catch (error) {
    check(name, false, error.stack);
  } finally {
    await send('Target.closeTarget', { targetId: tab.targetId }).catch(() => {});
  }
}

// ----------------------------------------------------------------- scenarios

try {
  const version = await send('Browser.getVersion');
  console.log(`${version.product}, extension ${EXTENSION_ID}\n`);

  await reset();
  const rules = await inExtension('chrome.declarativeNetRequest.getDynamicRules().then((rules) => rules.map((rule) => rule.id).sort())');
  check('redirect rules are installed', JSON.stringify(rules) === '[1,2,3]', `rule ids: ${JSON.stringify(rules)}`);

  await scenario('.eth host, name in the old ENS registry', async (tab) => {
    await go(tab, 'http://meinhard.eth/');
    const state = await settle(tab, atBee(MEINHARD_REF));
    check('http://meinhard.eth/ opens from Bee by reference', state.ok && state.title === 'Swarmenstein', describe(state));
  });

  await scenario('.eth host, ENSv2 name that Bee cannot resolve', async (tab) => {
    await go(tab, 'http://ethonswarm.eth/#/settings');
    const state = await settle(tab, atBee(ETHONSWARM_REF, '/#/settings'));
    check('http://ethonswarm.eth/#/settings opens from Bee and keeps its #fragment', state.ok && state.title === 'eth2swarm explorer', describe(state));
  });

  await scenario('explicit open with a path', async (tab) => {
    await go(tab, page('resolve.html') + '?open=' + encodeURIComponent('bzz://meinhard.eth/index.html?x=1'));
    const state = await settle(tab, atBee(MEINHARD_REF, '/index.html?x=1'));
    check('bzz://meinhard.eth/index.html?x=1 keeps path and query', state.ok, describe(state));
  });

  await scenario('bzz:// link on a web page', async (tab) => {
    await go(tab, `${LOCAL}/links.html`);
    await settle(tab, ({ title }) => title === 'Links');
    await clickLink(tab, '#bzz');
    const state = await settle(tab, atBee(MEINHARD_REF));
    check('clicking <a href="bzz://meinhard.eth/"> opens from Bee', state.ok, describe(state));
  });

  await scenario('the browser itself tries to go to a bzz:// address', async (tab) => {
    // What Brave does when "bzz://meinhard.eth" is typed, and any browser when a script sets location.
    await go(tab, 'bzz://meinhard.eth');
    let state = await settle(tab, atBee(MEINHARD_REF));
    check('a navigation to bzz://meinhard.eth opens from Bee', state.ok, describe(state));
    await go(tab, `${LOCAL}/links.html`);
    await settle(tab, ({ title }) => title === 'Links');
    await evaluate(tab, 'void (location.href = "bzz://ethonswarm.eth/#/settings")');
    state = await settle(tab, atBee(ETHONSWARM_REF, '/#/settings'));
    check('location.href = "bzz://ethonswarm.eth/#/settings" opens from Bee', state.ok, describe(state));
  });

  await scenario('address-bar text that became a search', async (tab) => {
    await go(tab, `${LOCAL}/search?q=bzz%3A%2F%2Fmeinhard.eth`, 'generated');
    let state = await settle(tab, atBee(MEINHARD_REF));
    check('typed "bzz://meinhard.eth" (search page) opens from Bee', state.ok, describe(state));

    await go(tab, `${LOCAL}/search?q=meinhard.eth`, 'generated');
    state = await settle(tab, atBee(MEINHARD_REF));
    check('typed "meinhard.eth" (search page) opens from Bee', state.ok, describe(state));

    await go(tab, `${LOCAL}/search?q=meinhard.eth`, 'link');
    await sleep(2500);
    state = await info(tab);
    check('an ordinary search for "meinhard.eth" is left alone', state.url === `${LOCAL}/search?q=meinhard.eth`, describe(state));
  });

  await scenario('proxy link: ask, answer "Bee" for this session', async (tab) => {
    await reset();
    await go(tab, 'https://ethonswarm.eth.limo/#/settings');
    let state = await settle(tab, isAsk);
    check('a proxy link to a Swarm site asks first', state.ok, describe(state));
    await screenshot(tab, 'ask');
    await pressButton(tab, 'Use my Bee node');
    state = await settle(tab, atBee(ETHONSWARM_REF, '/#/settings'));
    check('"Use my Bee node" opens the site from Bee, fragment kept', state.ok, describe(state));

    await go(tab, 'https://meinhard.bzz.link/');
    state = await settle(tab, atBee(MEINHARD_REF));
    check('the next proxy link (bzz.link) goes to Bee without asking', state.ok, describe(state));
    const saved = await inExtension('chrome.storage.local.get("proxyMode").then((s) => s.proxyMode ?? null)');
    check('an answer without "remember" is not saved permanently', saved === null, `saved proxyMode: ${saved}`);
  });

  await scenario('proxy link: ask, answer "proxy" and remember', async (tab) => {
    await reset();
    await go(tab, 'https://ethonswarm.eth.limo/');
    await settle(tab, isAsk);
    await evaluate(tab, 'document.getElementById("remember").click()');
    await pressButton(tab, 'Keep using the proxy');
    let state = await settle(tab, ({ url, title }) => url === 'https://ethonswarm.eth.limo/' && title === 'eth2swarm explorer');
    check('"Keep using the proxy" stays on eth.limo', state.ok, describe(state));
    const saved = await inExtension('chrome.storage.local.get("proxyMode").then((s) => s.proxyMode)');
    check('"Remember this decision" saves the answer', saved === 'proxy', `saved proxyMode: ${saved}`);

    await go(tab, 'https://meinhard.eth.limo/');
    state = await settle(tab, ({ url, title }) => url === 'https://meinhard.eth.limo/' && title === 'Swarmenstein');
    check('later proxy links are left alone', state.ok, describe(state));
  });

  await scenario('proxy link: session answer "proxy"', async (tab) => {
    await reset();
    await go(tab, 'https://meinhard.eth.limo/');
    await settle(tab, isAsk);
    await pressButton(tab, 'Keep using the proxy');
    let state = await settle(tab, ({ url, title }) => url === 'https://meinhard.eth.limo/' && title === 'Swarmenstein');
    check('"Keep using the proxy" without remember stays on the proxy', state.ok, describe(state));
    await go(tab, 'https://ethonswarm.bzz.link/');
    state = await settle(tab, ({ url, title }) => url === 'https://ethonswarm.bzz.link/' && title === 'eth2swarm explorer');
    check('and so does the next proxy link in the same session', state.ok, describe(state));
  });

  await scenario('proxy link to a site that is not on Swarm', async (tab) => {
    await reset();
    await go(tab, 'https://vitalik.eth.limo/');
    const state = await settle(tab, ({ url, title }) => url.startsWith('https://vitalik.eth.limo/') && title !== '' && !isAsk({ title }) && !title.startsWith('Opening'));
    check('an IPFS site on eth.limo stays on eth.limo, no question asked', state.ok, describe(state));
  });

  await scenario('proxy link clicked on an unrelated site', async (tab) => {
    await reset({ proxyMode: 'bee' });
    await go(tab, 'https://example.com/');
    await settle(tab, ({ title }) => title === 'Example Domain');
    await evaluate(tab, 'void (location.href = "https://meinhard.eth.limo/")');
    const state = await settle(tab, atBee(MEINHARD_REF));
    check('"always Bee": a proxy link followed from example.com opens from Bee', state.ok, describe(state));
  });

  await scenario('other proxy shapes', async (tab) => {
    await reset({ proxyMode: 'bee' });
    await go(tab, 'https://api.gateway.ethswarm.org/bzz/meinhard.eth/index.html');
    let state = await settle(tab, atBee(MEINHARD_REF, '/index.html'));
    check('api.gateway.ethswarm.org/bzz/<name>/… opens from Bee', state.ok, describe(state));
    await go(tab, `https://${MEINHARD_CID}.bzz.link/`);
    state = await settle(tab, atBee(MEINHARD_REF));
    check('<cid>.bzz.link opens from Bee', state.ok, describe(state));
  });

  await scenario('keep the name in the address', async (tab) => {
    await reset({ keepName: true });
    await go(tab, 'http://meinhard.eth/');
    let state = await settle(tab, atBee('meinhard.eth'));
    check('keepName: meinhard.eth keeps its name (Bee can resolve it)', state.ok, describe(state));
    await go(tab, 'http://ethonswarm.eth/');
    state = await settle(tab, atBee(ETHONSWARM_REF));
    check('keepName: ethonswarm.eth falls back to the reference (Bee cannot)', state.ok, describe(state));
  });

  await scenario('names without Swarm content', async (tab) => {
    await reset();
    await go(tab, 'http://zz-no-such-name-93417.eth/');
    let state = await settle(tab, ({ title }) => title === 'zz-no-such-name-93417.eth is not on Swarm');
    check('an unregistered name gets an explanation', state.ok, describe(state));
    // With Brave's own ENS support switched on, Brave opens IPFS names itself before the extension is asked.
    if (process.env.BRAVE_ENS === '3') return;
    await go(tab, 'http://vitalik.eth/');
    state = await settle(tab, ({ title }) => title === 'vitalik.eth is not on Swarm');
    check('an IPFS name gets an explanation', state.ok, describe(state));
    await screenshot(tab, 'not-swarm');
    await pressButton(tab, 'Open on eth.limo instead');
    state = await settle(tab, ({ url, title }) => url.startsWith('https://vitalik.eth.limo/') && !title.includes('Swarm'));
    check('and can continue on eth.limo', state.ok, describe(state));
  });

  await scenario('Bee is not running', async (tab) => {
    await reset({ beeUrl: 'http://localhost:9' });
    await go(tab, 'http://meinhard.eth/');
    let state = await settle(tab, ({ title }) => title === 'Your Bee node is not answering');
    check('a .eth address says that Bee is not answering', state.ok, describe(state));
    await screenshot(tab, 'bee-down');
    await go(tab, 'https://meinhard.eth.limo/');
    state = await settle(tab, ({ url, title }) => url === 'https://meinhard.eth.limo/' && title === 'Swarmenstein');
    check('a proxy link quietly stays on the proxy', state.ok, describe(state));
  });

  await reset();
  if (process.env.SHOTS) {
    await go(admin, page('options.html'));
    await settle(admin, ({ title }) => title === 'Swarm Bee Redirect options');
    await screenshot(admin, 'options');
    await send('Emulation.setDeviceMetricsOverride', { width: 340, height: 230, deviceScaleFactor: 1, mobile: false }, admin.sessionId);
    await go(admin, page('popup.html'));
    await settle(admin, ({ title }) => title === 'Swarm Bee Redirect');
    await sleep(800);
    await screenshot(admin, 'popup');
  }
} finally {
  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  await closeBrowser();
  socket.close();
  server.close();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(failures ? 1 : 0);
}
