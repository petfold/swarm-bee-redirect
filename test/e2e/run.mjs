// End-to-end check of the unpacked extension in a real, headless browser.
//
//   npm run test:e2e                      Brave
//   BROWSER=firefox npm run test:e2e      Firefox
//   BROWSER=chromium PROFILE_BASE=$HOME/snap/chromium/common npm run test:e2e
//
// Needs a Bee node on http://localhost:1633 and internet access: it resolves
// real ENS names (meinhard.eth, ethonswarm.eth, vitalik.eth) and visits real
// web proxies. Set SHOTS=/some/dir to keep screenshots of the extension pages,
// ONLY="part of a scenario name" to run just the scenarios that match.
// SHOT_SIZE=1280x800 sets the size of those screenshots.
// PROFILE_BASE is where the throw-away browser profile goes; a snap-packaged
// Chromium cannot see /tmp and needs the folder shown above.

import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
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

const { launch } = await import(/firefox/i.test(BROWSER) ? './firefox.mjs' : './chromium.mjs');
const browser = await launch({
  command: BROWSER,
  extensionDir: EXTENSION_DIR,
  profileBase: process.env.PROFILE_BASE,
  searchBase: `${LOCAL}/search?q=`,
  braveEns: process.env.BRAVE_ENS,
}).catch((error) => {
  console.error(`Could not start ${BROWSER}: ${error.message}`);
  process.exit(1);
});
const { page, go, type, info, evaluate, click } = browser;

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
      if (test(again)) return { ...again, ok: true };
    }
    await sleep(150);
  } while (Date.now() < deadline);
  return state;
}

/** Waits until the page in the tab has finished loading. */
async function loaded(tab, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && (await evaluate(tab, 'document.readyState').catch(() => '')) !== 'complete') await sleep(150);
}

const pressButton = (tab, label) =>
  evaluate(tab, `[...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);

// SHOT_SIZE=1280x800 gives screenshots the size the Chrome Web Store asks for.
const [shotWidth, shotHeight] = (process.env.SHOT_SIZE ?? '').split('x').map(Number);
const SHOT_SIZE = shotHeight ? { width: shotWidth, height: shotHeight } : undefined;
let shot = 0;
async function screenshot(tab, name, viewport) {
  if (!process.env.SHOTS) return;
  viewport ??= SHOT_SIZE;
  writeFileSync(join(process.env.SHOTS, `${String(++shot).padStart(2, '0')}-${name}.png`), await browser.screenshot(tab, viewport));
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

const admin = await browser.openTab();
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
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  const tab = await browser.openTab();
  try {
    await run(tab);
  } catch (error) {
    check(name, false, error.stack);
  } finally {
    await browser.closeTab(tab);
  }
}

// ----------------------------------------------------------------- scenarios

try {
  console.log(`${browser.product}, extension ${browser.extensionId}`);
  console.log(`address bar: ${browser.realAddressBar ? 'real typing' : 'imitated (a search page marked as generated from typed text)'}\n`);

  await reset();
  const rules = await inExtension('chrome.declarativeNetRequest.getDynamicRules().then((rules) => rules.map((rule) => rule.id).sort())');
  check('redirect rules are installed', JSON.stringify(rules) === '[1,2,3]', `rule ids: ${JSON.stringify(rules)}`);

  await scenario('.eth host, name in the old ENS registry', async (tab) => {
    await go(tab, 'http://meinhard.eth/');
    const state = await settle(tab, atBee(MEINHARD_REF));
    check('http://meinhard.eth/ opens from Bee by reference', state.ok && state.title === 'Swarmenstein', describe(state));
  });

  if (process.env.SHOTS) {
    await scenario('screenshot of a site', async (tab) => {
      await go(tab, page('resolve.html') + '?open=swarm.eth');
      await settle(tab, ({ url }) => url.startsWith(`${BEE}/bzz/`));
      await sleep(12_000); // let the site finish drawing
      await screenshot(tab, 'site');
    });
  }

  await scenario('a site that names its files from the root', async (tab) => {
    await go(tab, 'http://meinhard.eth/');
    await settle(tab, atBee(MEINHARD_REF));
    const fetched = await evaluate(tab, 'fetch("/public/nodes.json").then((r) => r.status + " " + r.url)');
    check('"/public/nodes.json" is fetched from inside the site', fetched === `200 ${BEE}/bzz/${MEINHARD_REF}/public/nodes.json`, `got ${fetched}`);
    const inside = await evaluate(tab, 'fetch("public/nodes.json").then((r) => r.status + " " + r.url)');
    check('addresses inside the site are untouched', inside === `200 ${BEE}/bzz/${MEINHARD_REF}/public/nodes.json`, `got ${inside}`);
    const play = 'document.getElementById("play-button").classList.contains("hidden")';
    for (let i = 0; i < 80 && (await evaluate(tab, play)); i++) await sleep(250);
    await click(tab, '#play-button');
    for (let i = 0; i < 40 && !(await evaluate(tab, play)); i++) await sleep(250);
    check('the game on meinhard.eth starts when Play is clicked', await evaluate(tab, play), 'the Play button is still showing');
    await evaluate(tab, 'void (location.href = "/index.html?x=1")');
    let state = await settle(tab, atBee(MEINHARD_REF, '/index.html?x=1'));
    check('a link to "/index.html?x=1" stays inside the site', state.ok, describe(state));
    await go(tab, `${LOCAL}/links.html`);
    await settle(tab, ({ title }) => title === 'Links');
    await go(tab, `${BEE}/health`);
    await sleep(1500);
    state = await info(tab);
    check('a tab that left the site reaches the Bee API again', state.url === `${BEE}/health`, describe(state));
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
    await click(tab, '#bzz');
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
    await type(tab, 'bzz://meinhard.eth');
    let state = await settle(tab, atBee(MEINHARD_REF));
    check('typed "bzz://meinhard.eth" opens from Bee', state.ok, describe(state));

    await type(tab, 'ethonswarm.eth');
    state = await settle(tab, atBee(ETHONSWARM_REF));
    check('typed "ethonswarm.eth" opens from Bee', state.ok, describe(state));

    // Firefox does nothing at all with this text: no search, no navigation, no keyword event.
    if (!browser.realAddressBar) {
      await type(tab, ' bzz meinhard.eth');
      state = await settle(tab, atBee(MEINHARD_REF));
      check('a search for " bzz meinhard.eth" (keyword after a space) opens from Bee', state.ok, describe(state));
    }

    await go(tab, `${LOCAL}/search?q=meinhard.eth`);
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

    // Firefox drops a navigation that the test driver starts while this page is still loading.
    await loaded(tab);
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
    await go(tab, page('resolve.html') + '?open=ethswarm.eth');
    state = await settle(tab, ({ title }) => title === 'ethswarm.eth is not on Swarm yet');
    const buttons = await evaluate(tab, 'document.querySelectorAll("button").length');
    check('a name without a content record gets an explanation and no proxy link', state.ok && buttons === 0, `${describe(state)}, ${buttons} button(s)`);
    // With Brave's own ENS support switched on, Brave opens IPFS names itself before the extension is asked.
    if (process.env.BRAVE_ENS === '3') return;
    await go(tab, 'http://vitalik.eth/');
    state = await settle(tab, ({ title }) => title === 'vitalik.eth is not on Swarm yet');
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

  await scenario('a tab that last showed a public site', async (tab) => {
    // Firefox guards requests from such a tab to this computer with a permission prompt.
    await reset();
    await go(tab, 'https://example.com/');
    await settle(tab, ({ title }) => title === 'Example Domain');
    await go(tab, page('resolve.html') + '?open=meinhard.eth');
    const state = await settle(tab, atBee(MEINHARD_REF));
    check('a name opened in a tab that last showed a public site reaches Bee', state.ok, describe(state));
  });

  if (browser.realAddressBar) {
    await scenario('more address-bar input', async (tab) => {
      await reset();
      await type(tab, 'bzz meinhard.eth');
      let state = await settle(tab, atBee(MEINHARD_REF));
      check('typed "bzz meinhard.eth" (the extension\'s keyword) opens from Bee', state.ok, describe(state));
      await type(tab, 'ethonswarm.eth/');
      state = await settle(tab, atBee(ETHONSWARM_REF));
      check('typed "ethonswarm.eth/" (an address, not a search) opens from Bee', state.ok, describe(state));
    });
  }

  await scenario('options page', async (tab) => {
    // Saving asks the browser for access to the hosts in the settings. Nothing can answer a browser
    // prompt here, so use an RPC endpoint on a host the extension has access to from the start.
    await reset({ rpcUrls: ['http://localhost:8545/'] });
    await go(tab, page('options.html'));
    await settle(tab, ({ title }) => title === 'Swarm Bee Redirect options');
    await evaluate(tab, 'void (document.getElementById("proxyMode").value = "bee")');
    await click(tab, '#form button.primary'); // a real click: the browser grants host access only inside one
    let message = '';
    for (let i = 0; i < 40 && !message; i++) {
      await sleep(250);
      message = await evaluate(tab, 'document.getElementById("message").textContent');
    }
    const saved = await inExtension('chrome.storage.local.get("proxyMode").then((s) => s.proxyMode ?? null)');
    check('Save stores the settings', message === 'Saved.' && saved === 'bee', `message: "${message}", saved proxyMode: ${saved}`);
  });

  await scenario('popup', async (tab) => {
    await reset();
    await go(tab, page('popup.html'));
    await settle(tab, ({ title }) => title === 'Swarm Bee Redirect');
    let status = '';
    for (let i = 0; i < 40 && !/^Bee|^No Bee/.test(status); i++) {
      await sleep(250);
      status = await evaluate(tab, 'document.getElementById("status").textContent');
    }
    check('the popup reports the running Bee node', /^Bee \d+\.\d+\.\d+ is running at http:\/\/localhost:1633\.$/.test(status), `status: "${status}"`);
    await screenshot(tab, 'popup', { width: 340, height: 230 });
  });

  await reset();
  if (process.env.SHOTS) {
    await go(admin, page('options.html'));
    await settle(admin, ({ title }) => title === 'Swarm Bee Redirect options');
    await screenshot(admin, 'options');
  }
} catch (error) {
  check('the test run itself', false, error.stack);
} finally {
  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  await browser.close();
  server.close();
  process.exit(failures ? 1 : 0);
}
