// Drives Brave, Chromium or Chrome over the DevTools protocol.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Starts the browser with the unpacked extension loaded.
 * `searchBase` + text is the page that a search for address-bar text opens; `braveEns` is Brave's own
 * ENS setting (brave://settings/web3): 0 = ask (default), 1 = disabled, 3 = enabled.
 */
export async function launch({ command, extensionDir, profileBase, searchBase, braveEns }) {
  // Chrome derives an unpacked extension's id from its absolute path.
  const extensionId = [...createHash('sha256').update(extensionDir).digest().subarray(0, 16)]
    .map((byte) => String.fromCharCode(97 + (byte >> 4)) + String.fromCharCode(97 + (byte & 15)))
    .join('');

  const profile = mkdtempSync(join(profileBase ?? tmpdir(), 'swarm-bee-redirect-'));
  if (braveEns) writeFileSync(join(profile, 'Local State'), JSON.stringify({ brave: { ens: { resolve_method: Number(braveEns) } } }));

  const browser = spawn(
    command,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      `--load-extension=${extensionDir}`,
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

  const navigate = (tab, url, transitionType) => send('Page.navigate', { url, ...(transitionType && { transitionType }) }, tab.sessionId);

  async function evaluate(tab, expression) {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, tab.sessionId);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  return {
    product: (await send('Browser.getVersion')).product,
    extensionId,
    /** The address bar cannot be reached over this protocol; type() imitates what typing leads to. */
    realAddressBar: false,
    page: (file) => `chrome-extension://${extensionId}/${file}`,

    async openTab() {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Page.enable', {}, sessionId);
      return { targetId, sessionId };
    },
    closeTab: (tab) => send('Target.closeTarget', { targetId: tab.targetId }).catch(() => {}),

    go: (tab, url) => navigate(tab, url),
    /** Text that the browser searches for: the search page opens, marked as generated from address-bar text. */
    type: (tab, text) => navigate(tab, searchBase + encodeURIComponent(text), 'generated'),

    async info(tab) {
      const { url, title } = (await send('Target.getTargetInfo', { targetId: tab.targetId })).targetInfo;
      return { url, title };
    },
    evaluate,

    /** A real mouse click in the middle of the element. */
    async click(tab, selector) {
      const { x, y } = await evaluate(
        tab,
        `(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
      );
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, tab.sessionId);
    },

    /** PNG bytes; `viewport` ({ width, height }) resizes the page first. */
    async screenshot(tab, viewport) {
      if (viewport) await send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false }, tab.sessionId);
      const { data } = await send('Page.captureScreenshot', { format: 'png' }, tab.sessionId);
      return Buffer.from(data, 'base64');
    },

    /** Asks the browser to quit, then makes sure nothing of it is left running. */
    async close() {
      await Promise.race([send('Browser.close').catch(() => {}), sleep(2000)]);
      await Promise.race([browserGone, sleep(3000)]);
      try {
        process.kill(-browser.pid, 'SIGKILL');
      } catch {
        // the whole group has already exited
      }
      socket.close();
      await sleep(300);
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}
