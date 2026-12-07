export const DEFAULTS = Object.freeze({
  /** Bee API endpoint. */
  beeUrl: 'http://localhost:1633',
  /** What to do with links to web proxies: 'ask' | 'bee' | 'proxy'. */
  proxyMode: 'ask',
  /** Web proxies for Swarm/ENS sites. "host" = name.host, "host/bzz" = host/bzz/name. */
  gateways: ['eth.limo', 'eth.link', 'bzz.link', 'bzz.limo', 'bzz.link/bzz', 'api.gateway.ethswarm.org/bzz'],
  /** Ethereum mainnet JSON-RPC endpoints for ENS lookups; two of them must agree on an answer. */
  rpcUrls: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://mainnet.gateway.tenderly.co'],
  /** Catch "name.eth" / "bzz://…" typed in the address bar when the browser searches for it. */
  catchSearch: true,
  /** Keep the .eth name in the Bee URL when Bee's own resolver can handle it (slower). */
  keepName: false,
});

export async function getSettings() {
  return { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
}

export const saveSettings = (patch) => chrome.storage.local.set(patch);

/** Answer given to the "replace proxy links?" prompt without "remember": lasts until the browser closes. */
export async function getSessionProxyChoice() {
  return (await chrome.storage.session.get('proxyChoice')).proxyChoice ?? null;
}

export const setSessionProxyChoice = (choice) =>
  choice ? chrome.storage.session.set({ proxyChoice: choice }) : chrome.storage.session.remove('proxyChoice');

/** The saved setting, or this session's answer while the setting is still "ask". */
export async function effectiveProxyMode(settings) {
  if (settings.proxyMode !== 'ask') return settings.proxyMode;
  return (await getSessionProxyChoice()) ?? 'ask';
}

/** Address of the extension page that resolves `text` and forwards to Bee. */
export const openerUrl = (text) => `${chrome.runtime.getURL('resolve.html')}?open=${encodeURIComponent(text)}`;
