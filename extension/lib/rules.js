// declarativeNetRequest rules. They send top-level navigations to .eth hosts and
// to web proxies into resolve.html, which decides where the tab ends up.

import { getSettings, getSessionProxyChoice } from './settings.js';
import { splitGateways, outsideSiteRegex } from './target.js';

const dnr = chrome.declarativeNetRequest;

// Dynamic rules (persist across restarts)
const RULE_ETH_HOSTS = 1;
const RULE_SUB_PROXIES = 2;
const RULE_PATH_PROXIES = 3;
// Session rules (gone when the browser closes)
const RULE_SESSION_SUB_PROXIES = 10;
const RULE_SESSION_PATH_PROXIES = 11;
const RULE_SESSION_HOSTS = 20;
const RULE_SITE_FIRST = 100; // one per tab that shows a Swarm site, up to RULE_SITE_LAST
const RULE_SITE_LAST = 999;
const RULE_ONE_SHOT_BASE = 1000; // + tab id

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const alternatives = (hosts) => hosts.map(escapeRegex).join('|');

// Hosts only: a URL with credentials or a port is never one of these links (see parseTarget).
/** http(s)://<labels>.<suffix>[/…] */
const hostSuffixRegex = (suffixes) => `^https?://[a-z0-9._-]+\\.(${alternatives(suffixes)})(/.*)?$`;
/** http(s)://<host>/bzz/<name or reference>… */
const bzzPathRegex = (hosts) => `^https?://(${alternatives(hosts)})/bzz/[^/?#]+.*$`;

const condition = (regexFilter) => ({ regexFilter, resourceTypes: ['main_frame'], requestMethods: ['get'] });

/** Brings the rules in line with the saved settings and this session's proxy choice. */
export async function syncRules() {
  const settings = await getSettings();
  const sessionChoice = await getSessionProxyChoice();
  const { sub, path } = splitGateways(settings.gateways);
  const resolver = chrome.runtime.getURL('resolve.html');

  const redirect = (id, regexFilter) => ({
    id,
    priority: 1,
    condition: condition(regexFilter),
    // \0 is the whole matched URL; resolve.js reads it back verbatim.
    action: { type: 'redirect', redirect: { regexSubstitution: `${resolver}?nav=\\0` } },
  });
  const allow = (id, regexFilter) => ({ id, priority: 3, condition: condition(regexFilter), action: { type: 'allow' } });

  // Bare .eth hosts do not exist in DNS, so they always go to the resolver page.
  const dynamicRules = [redirect(RULE_ETH_HOSTS, hostSuffixRegex(['eth']))];
  if (settings.proxyMode !== 'proxy') {
    if (sub.length) dynamicRules.push(redirect(RULE_SUB_PROXIES, hostSuffixRegex(sub)));
    if (path.length) dynamicRules.push(redirect(RULE_PATH_PROXIES, bzzPathRegex(path)));
  }
  await dnr.updateDynamicRules({
    removeRuleIds: [RULE_ETH_HOSTS, RULE_SUB_PROXIES, RULE_PATH_PROXIES],
    addRules: dynamicRules,
  });

  // "Keep using the proxy" without "remember": leave proxy links alone for this session only.
  const sessionRules = [];
  if (settings.proxyMode === 'ask' && sessionChoice === 'proxy') {
    if (sub.length) sessionRules.push(allow(RULE_SESSION_SUB_PROXIES, hostSuffixRegex(sub)));
    if (path.length) sessionRules.push(allow(RULE_SESSION_PATH_PROXIES, bzzPathRegex(path)));
  }
  await dnr.updateSessionRules({
    removeRuleIds: [RULE_SESSION_SUB_PROXIES, RULE_SESSION_PATH_PROXIES],
    addRules: sessionRules,
  });
}

/** Stops intercepting one proxy host for the rest of the session (e.g. a site that is on IPFS, not Swarm). */
export async function allowHostForSession(host) {
  const existing = (await dnr.getSessionRules()).find((rule) => rule.id === RULE_SESSION_HOSTS);
  const hosts = new Set(existing?.condition.requestDomains ?? []);
  hosts.add(host);
  await dnr.updateSessionRules({
    removeRuleIds: [RULE_SESSION_HOSTS],
    addRules: [
      {
        id: RULE_SESSION_HOSTS,
        priority: 2,
        condition: { requestDomains: [...hosts], resourceTypes: ['main_frame'] },
        action: { type: 'allow' },
      },
    ],
  });
}

/** Lets the next navigation of one tab reach `host` untouched; the background clears it afterwards. */
export async function allowOnce(tabId, host) {
  const id = RULE_ONE_SHOT_BASE + tabId;
  await dnr.updateSessionRules({
    removeRuleIds: [id],
    addRules: [
      {
        id,
        priority: 2,
        condition: { tabIds: [tabId], requestDomains: [host], resourceTypes: ['main_frame'] },
        action: { type: 'allow' },
      },
    ],
  });
}

export const clearAllowOnce = (tabId) => dnr.updateSessionRules({ removeRuleIds: [RULE_ONE_SHOT_BASE + tabId] });

// ------------------------------------------------ addresses from the site's root
//
// A site under /bzz/<id>/ that names its files from the root ("/public/data.json")
// asks the Bee node for an address outside the site and gets a 404. While a tab
// shows a Swarm site, one rule for that tab sends every address on the Bee node
// that is not under /bzz/ back into the site's folder.

// Named one by one: a rule without a list leaves out main_frame, and links to "/page" are navigations.
const ALL_TYPES = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'media', 'websocket', 'other'];

let siteRules = null; // tab id -> { id, base }; read back from the browser when the background restarts
let siteRuleQueue = Promise.resolve();

async function applySiteBase(tabId, base, beeUrl) {
  if (!siteRules) {
    siteRules = new Map();
    for (const rule of await dnr.getSessionRules()) {
      if (rule.id < RULE_SITE_FIRST || rule.id > RULE_SITE_LAST) continue;
      siteRules.set(rule.condition.tabIds[0], { id: rule.id, base: rule.action.redirect.regexSubstitution.slice(0, -2) });
    }
  }
  const current = siteRules.get(tabId);
  if ((current?.base ?? null) === base) return;
  if (!base) {
    siteRules.delete(tabId);
    return dnr.updateSessionRules({ removeRuleIds: [current.id] });
  }
  const used = new Set([...siteRules.values()].map((rule) => rule.id));
  let id = current?.id ?? RULE_SITE_FIRST;
  while (!current && used.has(id)) id++;
  if (id > RULE_SITE_LAST) return;
  siteRules.set(tabId, { id, base });
  await dnr.updateSessionRules({
    removeRuleIds: [id],
    addRules: [
      {
        id,
        priority: 1,
        condition: { tabIds: [tabId], regexFilter: outsideSiteRegex(beeUrl), resourceTypes: ALL_TYPES },
        action: { type: 'redirect', redirect: { regexSubstitution: `${base}\\1` } },
      },
    ],
  });
}

/**
 * Tells the rules which Swarm site folder a tab shows (`base`, see siteBaseOf), or
 * null when it shows something else. Resolves once the tab's rule is in place.
 */
export function setSiteBase(tabId, base, beeUrl) {
  siteRuleQueue = siteRuleQueue.then(() => applySiteBase(tabId, base, beeUrl)).catch(() => {});
  return siteRuleQueue;
}
