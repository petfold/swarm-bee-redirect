import { getSettings, openerUrl } from './lib/settings.js';
import { parseTarget } from './lib/target.js';
import { beeHealth } from './lib/bee.js';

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

const { reachable, version } = await beeHealth();
if (reachable) {
  $('status').textContent = `Bee${version ? ` ${version.split('-')[0]}` : ''} is running at ${bee}.`;
} else {
  $('status').textContent = `No Bee node answers at ${bee}.`;
  $('status').className = 'error';
}
