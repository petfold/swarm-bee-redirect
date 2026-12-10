import { getSettings, openerUrl } from './lib/settings.js';
import { syncRules, clearAllowOnce, setSiteBase } from './lib/rules.js';
import { typedTargetFromSearch, parseTarget, beeUrlFor, siteBaseOf } from './lib/target.js';

// ---------------------------------------------------------- redirect rules

chrome.runtime.onInstalled.addListener(() => syncRules());
chrome.runtime.onStartup.addListener(() => syncRules());

// ------------------------------------------------- "bzz" address-bar keyword

// Chromium takes markup and puts the typed text in place of %s; Firefox shows the description as it is.
const plainSuggestions = chrome.runtime.getURL('').startsWith('moz-extension:');
const suggest = (text) =>
  chrome.omnibox.setDefaultSuggestion({
    description: plainSuggestions ? `Open ${text || 'an address'} through your Bee node` : 'Open <match>%s</match> through your Bee node',
  });

chrome.omnibox.onInputStarted.addListener(() => suggest(''));
chrome.omnibox.onInputChanged.addListener((text) => {
  if (plainSuggestions) suggest(text.trim());
});

chrome.omnibox.onInputEntered.addListener((text, disposition) => {
  const url = openerUrl(text);
  if (disposition === 'currentTab') chrome.tabs.update({ url });
  else chrome.tabs.create({ url, active: disposition === 'newForegroundTab' });
});

// --------------------------------------- "name.eth" typed in the address bar
//
// Browsers do not know the .eth ending or the bzz: scheme, so typing either
// starts a web search. When a search page that was "generated" from address-bar
// text carries such an address, open it through Bee instead.

const webUrls = { url: [{ schemes: ['http', 'https'] }] };
const pendingTyped = new Map(); // tab id -> typed text, remembered across search-engine redirects

// Which Swarm site a tab shows, for addresses the site names from its root (lib/rules.js).
// Set as early as possible, so the rule is there before the page asks for its files.
// A tab is only taken off its site once it shows something else: a link to "/page"
// first heads for an address outside the site, and the rule is what brings it back.
async function trackSite(details, committed) {
  const bee = (await getSettings()).beeUrl;
  const base = siteBaseOf(details.url, bee);
  if (base || committed) await setSiteBase(details.tabId, base, bee);
}

chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  if (details.frameId !== 0) return;
  trackSite(details, false);
  const typed = typedTargetFromSearch(details.url);
  if (typed) pendingTyped.set(details.tabId, typed);
  else pendingTyped.delete(details.tabId);
}, webUrls);

// Safety net for .eth hosts. The redirect rule normally catches them before any
// request is made, but Brave answers such addresses with its own ENS page first.
// A tab that still shows a .eth address was therefore not handled: handle it here.
function rescueEthHost(details) {
  let host = '';
  try {
    host = new URL(details.url).hostname;
  } catch {
    return false;
  }
  if (!host.endsWith('.eth')) return false;
  // Same form as the redirect rule: the address follows "?nav=" verbatim.
  chrome.tabs.update(details.tabId, { url: `${chrome.runtime.getURL('resolve.html')}?nav=${details.url}` });
  return true;
}

chrome.webNavigation.onCommitted.addListener(async (details) => {
  if (details.frameId !== 0) return;
  clearAllowOnce(details.tabId);
  trackSite(details, true);
  if (rescueEthHost(details)) return;

  const typed = pendingTyped.get(details.tabId) ?? typedTargetFromSearch(details.url);
  pendingTyped.delete(details.tabId);
  if (!typed || details.transitionType !== 'generated') return;
  if (details.transitionQualifiers.includes('forward_back')) return; // Back must be able to reach the search page
  if (!(await getSettings()).catchSearch) return;
  chrome.tabs.update(details.tabId, { url: openerUrl(typed) });
}, webUrls);

chrome.webNavigation.onErrorOccurred.addListener((details) => {
  if (details.frameId !== 0) return;
  clearAllowOnce(details.tabId);
  rescueEthHost(details);
}, webUrls);

chrome.tabs.onRemoved.addListener((tabId) => {
  pendingTyped.delete(tabId);
  clearAllowOnce(tabId);
  setSiteBase(tabId, null);
});

// ----------------------------------------------------- bzz:// navigations
//
// No browser can load the bzz: scheme, so an attempt to go to such an address
// always ends in an error: Chromium and Firefox drop it, Brave shows its own ENS
// page or a DNS error. Whatever the error, take the tab over and open the address in Bee.
// (Clicks on bzz:// links never get this far; content.js handles them first.)

chrome.webNavigation.onErrorOccurred.addListener(
  (details) => {
    if (details.frameId === 0) chrome.tabs.update(details.tabId, { url: openerUrl(details.url) });
  },
  { url: [{ schemes: ['bzz'] }] },
);

// ------------------------------------------------- bzz:// links (content.js)

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== 'open-bzz' || typeof message.href !== 'string' || !sender.tab) return;
  if (!/^bzz:/i.test(message.href)) return;
  const url = openerUrl(message.href);
  if (message.newTab) chrome.tabs.create({ url, index: sender.tab.index + 1, openerTabId: sender.tab.id });
  else chrome.tabs.update(sender.tab.id, { url });
});

// ------------------------------------------------ questions for the Bee node
//
// The extension's own pages ask here instead of calling Bee themselves; lib/bee.js
// says why. The node's address comes from the settings, never from the message.

const fromOwnPage = (sender) => sender.id === chrome.runtime.id && sender.url?.startsWith(chrome.runtime.getURL(''));

async function beeHealth(bee) {
  const options = () => ({ cache: 'no-store', signal: AbortSignal.timeout(2500) });
  try {
    const { version } = await (await fetch(`${bee}/health`, options())).json();
    return { reachable: true, version: typeof version === 'string' ? version : null };
  } catch (error) {
    if (error.name === 'TimeoutError') return { reachable: false, version: null };
  }
  try {
    // The answer could not be read (no access to this host, or not Bee's JSON). Did anything answer at all?
    await fetch(`${bee}/health`, { ...options(), mode: 'no-cors' });
    return { reachable: true, version: null };
  } catch {
    return { reachable: false, version: null };
  }
}

async function beeServesName(bee, name) {
  if (parseTarget(name, [])?.kind !== 'ens') return false;
  try {
    return (await fetch(beeUrlFor(bee, name), { method: 'HEAD', signal: AbortSignal.timeout(8000) })).ok;
  } catch {
    return false;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const answer = { 'bee-health': beeHealth, 'bee-serves-name': (bee) => beeServesName(bee, String(message.name)) }[message?.type];
  if (!answer || !fromOwnPage(sender)) return;
  getSettings()
    .then((settings) => answer(settings.beeUrl.replace(/\/+$/, '')))
    .then(sendResponse, () => sendResponse(null));
  return true; // the answer comes later
});
