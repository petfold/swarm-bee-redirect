import { DEFAULTS, getSettings, saveSettings, getSessionProxyChoice, setSessionProxyChoice } from './lib/settings.js';
import { isValidGateway, splitGateways } from './lib/target.js';
import { syncRules } from './lib/rules.js';

const $ = (id) => document.getElementById(id);
const lines = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean);

function fill(settings) {
  $('beeUrl').value = settings.beeUrl;
  $('proxyMode').value = settings.proxyMode;
  $('gateways').value = settings.gateways.join('\n');
  $('rpcUrls').value = settings.rpcUrls.join('\n');
  $('keepName').checked = settings.keepName;
  $('catchSearch').checked = settings.catchSearch;
}

function say(text, isError = false) {
  $('message').textContent = text;
  $('message').className = isError ? 'error' : 'hint';
}

/** Reads the form; throws an Error with a message for the user when something is wrong. */
function read() {
  const httpUrl = (text, what) => {
    let url;
    try {
      url = new URL(text);
    } catch {
      throw new Error(`${what} "${text}" is not a valid address.`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`${what} "${text}" must start with http:// or https://.`);
    return url;
  };

  const beeUrl = httpUrl($('beeUrl').value.trim(), 'The Bee node address').href.replace(/\/+$/, '');
  const gateways = lines($('gateways').value).map((entry) => entry.toLowerCase().replace(/^\*?\./, ''));
  for (const entry of gateways) {
    if (!isValidGateway(entry)) throw new Error(`"${entry}" is not a proxy. Use a host such as eth.limo, or host/bzz.`);
  }
  const rpcUrls = lines($('rpcUrls').value).map((entry) => httpUrl(entry, 'The RPC endpoint').href);
  if (rpcUrls.length === 0) throw new Error('Enter at least one Ethereum RPC endpoint.');

  return {
    beeUrl,
    proxyMode: $('proxyMode').value,
    gateways: [...new Set(gateways)],
    rpcUrls: [...new Set(rpcUrls)],
    keepName: $('keepName').checked,
    catchSearch: $('catchSearch').checked,
  };
}

/** Host access the settings need: redirecting a proxy's links and talking to Bee and the RPC endpoints. */
function neededOrigins(settings) {
  const { sub, path } = splitGateways(settings.gateways);
  return [
    '*://*.eth/*',
    ...sub.map((host) => `*://*.${host}/*`),
    ...path.map((host) => `*://${host}/*`),
    ...[settings.beeUrl, ...settings.rpcUrls].map((url) => `${new URL(url).protocol}//${new URL(url).hostname}/*`),
  ];
}

async function save(settings) {
  // Asks the browser only for hosts that are not already granted; must run inside the click.
  const granted = await chrome.permissions.request({ origins: neededOrigins(settings) });
  if (!granted) return say('Not saved: the browser did not grant access to the hosts these settings need.', true);

  await saveSettings(settings);
  await setSessionProxyChoice(null); // the saved setting now decides
  await syncRules();
  $('sessionNote').hidden = true;
  fill(settings);
  say('Saved.');
}

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await save(read());
  } catch (error) {
    say(error.message, true);
  }
});

$('reset').addEventListener('click', () => save({ ...DEFAULTS }).catch((error) => say(error.message, true)));

const settings = await getSettings();
fill(settings);
const sessionChoice = await getSessionProxyChoice();
if (settings.proxyMode === 'ask' && sessionChoice) {
  $('sessionNote').textContent =
    sessionChoice === 'bee'
      ? 'Until you close the browser, proxy links load from your Bee node, as you answered. Saving here replaces that answer.'
      : 'Until you close the browser, proxy links are left alone, as you answered. Saving here replaces that answer.';
  $('sessionNote').hidden = false;
}
