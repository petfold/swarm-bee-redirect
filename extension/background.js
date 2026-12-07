import { getSettings, openerUrl } from './lib/settings.js';
import { syncRules, clearAllowOnce } from './lib/rules.js';
import { typedTargetFromSearch } from './lib/target.js';

// ---------------------------------------------------------- redirect rules

chrome.runtime.onInstalled.addListener(() => syncRules());
chrome.runtime.onStartup.addListener(() => syncRules());

// ------------------------------------------------- "bzz" address-bar keyword

chrome.omnibox.onInputStarted.addListener(() => {
  chrome.omnibox.setDefaultSuggestion({ description: 'Open <match>%s</match> through your Bee node' });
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

chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  if (details.frameId !== 0) return;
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
});

// ----------------------------------------------------- bzz:// navigations
//
// No browser can load the bzz: scheme, so an attempt to go to such an address
// always ends in an error: Chromium drops it, Brave shows its own ENS page or a
// DNS error. Whatever the error, take the tab over and open the address in Bee.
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
