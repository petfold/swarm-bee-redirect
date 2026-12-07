// The page every intercepted address passes through. It works out the Swarm
// reference, checks that Bee is there, asks about web proxies when it has to,
// and then replaces itself with the real destination.

import { getSettings, saveSettings, effectiveProxyMode, setSessionProxyChoice } from './lib/settings.js';
import { parseTarget, proxyHostOf, beeUrlFor } from './lib/target.js';
import { lookupContenthash } from './lib/ens.js';
import { syncRules, allowHostForSession, allowOnce } from './lib/rules.js';

const LOOKUP_TTL_MS = 5 * 60_000;
const BEE_NAME_TTL_MS = 10 * 60_000;

const $ = (id) => document.getElementById(id);
const code = (text) => ({ code: text });

// ---------------------------------------------------------------------- view

/** `detail` is a string or a list of strings and code(...) parts; everything is inserted as text. */
function show({ title, detail = '', actions = [], remember = false }) {
  document.title = title;
  $('title').textContent = title;
  $('detail').replaceChildren(
    ...[].concat(detail).map((part) => (typeof part === 'string' ? part : Object.assign(document.createElement('code'), { textContent: part.code }))),
  );
  $('remember-block').hidden = !remember;
  $('actions').replaceChildren(
    ...actions.map(({ label, primary, run }) => {
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
      if (primary) button.className = 'primary';
      button.addEventListener('click', async () => {
        for (const other of $('actions').children) other.disabled = true;
        try {
          await run();
        } catch (error) {
          showFailure(error);
        }
      });
      return button;
    }),
  );
  $('actions').querySelector('.primary')?.focus();
}

const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? '' : '.');
const tryAgain = { label: 'Try again', primary: true, run: () => location.reload() };
const openOptions = { label: 'Options', run: () => chrome.runtime.openOptionsPage() };

function showFailure(error) {
  show({ title: 'Something went wrong', detail: sentence(error?.message ?? String(error)), actions: [tryAgain] });
}

// ------------------------------------------------------------------- helpers

function readRequest() {
  const { search, hash } = location;
  // "?nav=" comes from the redirect rule and is followed by the intercepted URL, verbatim.
  if (search.startsWith('?nav=')) return { text: search.slice(5) + hash, intercepted: true };
  return { text: new URLSearchParams(search).get('open') ?? '', intercepted: false };
}

async function cached(key, ttlMs, compute) {
  const hit = (await chrome.storage.session.get(key))[key];
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await compute();
  await chrome.storage.session.set({ [key]: { at: Date.now(), value } });
  return value;
}

async function beeReachable(bee) {
  try {
    // no-cors: only "did anything answer" matters, and it works for any Bee address.
    await fetch(`${bee}/health`, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(2500) });
    return true;
  } catch {
    return false;
  }
}

/** Whether Bee's own ENS resolver can serve this name (it cannot for every .eth name). */
async function beeResolvesName(bee, name) {
  try {
    const response = await fetch(beeUrlFor(bee, name), { method: 'HEAD', signal: AbortSignal.timeout(8000) });
    return response.ok;
  } catch {
    return false;
  }
}

/** Leaves the next navigation of this tab to the web proxy, then goes there. */
async function continueToProxy(url) {
  const host = new URL(url).hostname;
  const tab = await chrome.tabs.getCurrent();
  if (tab) await allowOnce(tab.id, host);
  else await allowHostForSession(host);
  location.replace(url);
}

// ---------------------------------------------------------------------- flow

async function main() {
  const settings = await getSettings();
  const bee = settings.beeUrl.replace(/\/+$/, '');
  const { text, intercepted } = readRequest();
  const target = parseTarget(text, settings.gateways);

  if (!target) {
    // An intercepted proxy link this extension cannot interpret is the proxy's business.
    if (intercepted && proxyHostOf(text, settings.gateways)) return continueToProxy(text);
    return show({
      title: 'Nothing to open',
      detail: text
        ? [code(text), ' is not a .eth name, a bzz:// link or a Swarm reference that this extension can open.']
        : 'No address was given.',
      actions: [openOptions],
    });
  }

  // Set only when the browser was on its way to a web proxy; typed and clicked addresses always go to Bee.
  const proxyUrl = intercepted ? target.proxyUrl : null;
  const isName = target.kind === 'ens';
  const label = isName ? target.id : `${target.id.slice(0, 8)}…${target.id.slice(-6)}`;
  // For names: the same site on eth.limo, offered when Bee cannot help.
  const fallbackUrl = proxyUrl ?? (isName ? `https://${target.id}.limo${target.rest}` : null);
  const useProxy = fallbackUrl && {
    label: `Open on ${new URL(fallbackUrl).hostname.split('.').slice(-2).join('.')} instead`,
    run: () => continueToProxy(fallbackUrl),
  };

  show({ title: `Opening ${label}`, detail: isName ? 'Looking up the name in ENS…' : 'Contacting your Bee node…' });
  const beeCheck = beeReachable(bee);

  let lookup = { protocol: 'swarm', hash: target.id };
  if (isName) {
    try {
      lookup = await cached(`ens:${target.id}`, LOOKUP_TTL_MS, () => lookupContenthash(target.id, settings.rpcUrls));
    } catch (error) {
      if (proxyUrl) return continueToProxy(proxyUrl);
      return show({
        title: `Could not look up ${label}`,
        detail: sentence(error.message),
        actions: [tryAgain, { label: 'Let Bee look it up', run: () => location.replace(beeUrlFor(bee, target.id, target.rest)) }, useProxy, openOptions].filter(Boolean),
      });
    }
  }

  if (lookup.protocol !== 'swarm') {
    if (proxyUrl) {
      // Not a Swarm site, so the proxy is the right place for it: stop intercepting this host.
      if (target.proxyStyle === 'sub') {
        await allowHostForSession(new URL(proxyUrl).hostname);
        return location.replace(proxyUrl);
      }
      return continueToProxy(proxyUrl);
    }
    const why = {
      'not-found': ' was not found in ENS.',
      'no-record': ' is registered in ENS but has no content record.',
      offchain: ' keeps its records outside the Ethereum chain, which this extension does not follow.',
    };
    return show({
      title: `${label} is not on Swarm`,
      detail: [code(target.id), lookup.protocol ? ` points to ${lookup.protocol}, which a Bee node cannot serve.` : why[lookup.reason]],
      actions: lookup.reason === 'not-found' ? [] : [{ ...useProxy, primary: true }],
    });
  }

  const openInBee = async () => {
    let id = lookup.hash;
    if (isName && settings.keepName) {
      const byName = await cached(`beeName:${target.id}`, BEE_NAME_TTL_MS, () => beeResolvesName(bee, target.id));
      if (byName) id = target.id;
    }
    location.replace(beeUrlFor(bee, id, target.rest));
  };

  const beeDown = () =>
    show({
      title: 'Your Bee node is not answering',
      detail: ['Nothing answered at ', code(bee), '. Start Bee or Swarm Desktop and try again, or change the address in the options.'],
      actions: [tryAgain, useProxy, openOptions].filter(Boolean),
    });

  if (!proxyUrl) return (await beeCheck) ? openInBee() : beeDown();

  const mode = await effectiveProxyMode(settings);
  if (mode === 'proxy') return continueToProxy(proxyUrl);
  if (!(await beeCheck)) return mode === 'bee' ? beeDown() : continueToProxy(proxyUrl);
  if (mode === 'bee') return openInBee();

  const decide = async (choice) => {
    if ($('remember').checked) {
      await saveSettings({ proxyMode: choice });
      await setSessionProxyChoice(null);
    } else {
      await setSessionProxyChoice(choice);
    }
    await syncRules();
    return choice === 'bee' ? openInBee() : location.replace(proxyUrl);
  };
  show({
    title: 'Replace proxy links with direct Bee calls?',
    detail: [
      code(new URL(proxyUrl).hostname),
      ' is a web proxy for a site stored on Swarm. Your Bee node at ',
      code(bee),
      ' can load the same site directly, without the proxy. Your answer applies to this link and to all later proxy links.',
    ],
    remember: true,
    actions: [
      { label: 'Use my Bee node', primary: true, run: () => decide('bee') },
      { label: 'Keep using the proxy', run: () => decide('proxy') },
    ],
  });
}

if (window.top === window) main().catch(showFailure);
