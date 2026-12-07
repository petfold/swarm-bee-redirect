import { getSettings, openerUrl } from './lib/settings.js';
import { parseTarget } from './lib/target.js';

const $ = (id) => document.getElementById(id);
const settings = await getSettings();
const bee = settings.beeUrl.replace(/\/+$/, '');

$('open').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = $('address').value.trim();
  const valid = parseTarget(text, settings.gateways) !== null;
  $('error').hidden = valid;
  if (!valid) return;
  chrome.tabs.create({ url: openerUrl(text) });
  window.close();
});

$('address').addEventListener('input', () => {
  $('error').hidden = true;
});

$('options').addEventListener('click', () => chrome.runtime.openOptionsPage());

try {
  const response = await fetch(`${bee}/health`, { cache: 'no-store', signal: AbortSignal.timeout(2500) });
  const { version } = await response.json();
  $('status').textContent = `Bee ${String(version).split('-')[0]} is running at ${bee}.`;
} catch {
  $('status').textContent = `No Bee node answers at ${bee}.`;
  $('status').className = 'error';
}
