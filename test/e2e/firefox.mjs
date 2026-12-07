// Drives Firefox over Marionette, with the extension installed as a temporary add-on.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Marionette, freePort } from './marionette.mjs';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const ENTER = '';

/** `searchBase` + text is the page that a search for address-bar text opens; it becomes the default search engine. */
export async function launch({ command, extensionDir, profileBase, searchBase }) {
  // The snap package of Firefox cannot see /tmp, but it can see its own "common" folder.
  const snapCommon = join(homedir(), 'snap/firefox/common');
  const profile = mkdtempSync(join(profileBase ?? (existsSync(snapCommon) ? snapCommon : tmpdir()), 'swarm-bee-redirect-'));
  const port = await freePort();
  const prefs = {
    'marionette.port': port,
    'app.update.auto': false,
    'browser.aboutwelcome.enabled': false,
    'browser.newtabpage.enabled': false,
    'browser.shell.checkDefaultBrowser': false,
    'browser.startup.homepage_override.mstone': 'ignore',
    'browser.startup.page': 0,
    'datareporting.policy.dataSubmissionEnabled': false,
    'network.captive-portal-service.enabled': false,
    'toolkit.telemetry.reportingpolicy.firstRun': false,
    // The address bar must not consult anything while text is being typed into it.
    'browser.search.suggest.enabled': false,
    'browser.urlbar.suggest.searches': false,
  };
  writeFileSync(
    join(profile, 'user.js'),
    Object.entries(prefs).map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});\n`).join(''),
  );

  const browser = spawn(
    command,
    ['--headless', '--marionette', '--remote-allow-system-access', '--no-remote', '--width', '900', '--height', '700', '--profile', profile, 'about:blank'],
    // Own process group: the command may be a wrapper script, and the real browser must go too.
    { stdio: 'ignore', detached: true, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } },
  );
  const browserGone = new Promise((done) => browser.once('exit', done));

  let client;
  async function close() {
    if (client) {
      await Promise.race([client.send('Marionette:Quit', { flags: ['eForceQuit'] }).catch(() => {}), sleep(3000)]);
      client.close();
    }
    await Promise.race([browserGone, sleep(3000)]);
    try {
      process.kill(-browser.pid, 'SIGKILL');
    } catch {
      // the whole group has already exited
    }
    await sleep(300);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  try {
    client = await Marionette.connect(port);
    const send = (command_, params) => client.send(command_, params);
    // "none": a navigation command returns at once; the scenarios wait for the page they expect.
    const { capabilities } = await send('WebDriver:NewSession', { capabilities: { alwaysMatch: { pageLoadStrategy: 'none' } } });
    await send('WebDriver:SetTimeouts', { script: 60_000 });

    /** Runs a function body in the browser's own (privileged) scope. */
    async function inBrowser(script, args = []) {
      await send('Marionette:SetContext', { value: 'chrome' });
      try {
        return (await send('WebDriver:ExecuteScript', { script, args })).value;
      } finally {
        await send('Marionette:SetContext', { value: 'content' });
      }
    }

    const { value: addonId } = await send('Addon:Install', { path: extensionDir, temporary: true });
    const host = await inBrowser('return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname', [addonId]);

    // Typed text that is not an address goes to the default search engine: make that the local stand-in.
    await inBrowser(
      `return (async () => {
        // Where the search service lives has changed between Firefox versions.
        const search = Services.search ?? ChromeUtils.importESModule('moz-src:///toolkit/components/search/SearchService.sys.mjs').SearchService;
        await search.init();
        const engine = await search.addUserEngine({ name: 'Local test search', url: arguments[0] });
        await search.setDefault(engine ?? search.getEngineByName('Local test search'), 0);
      })()`,
      [`${searchBase}{searchTerms}`],
    );

    let current = null;
    async function use(tab) {
      if (current === tab.handle) return;
      await send('WebDriver:SwitchToWindow', { handle: tab.handle, focus: true });
      current = tab.handle;
    }
    const elementId = (found) => Object.values(found.value)[0];

    return {
      product: `Firefox ${capabilities.browserVersion}`,
      extensionId: addonId,
      /** type() puts the text into the real address bar and presses Enter. */
      realAddressBar: true,
      page: (file) => `moz-extension://${host}/${file}`,

      async openTab() {
        const { handle } = await send('WebDriver:NewWindow', { type: 'tab', focus: true });
        return { handle };
      },
      async closeTab(tab) {
        current = null;
        try {
          await use(tab);
          // Marionette stays attached to the closed tab until told otherwise: move to one that is left.
          const [remaining] = await send('WebDriver:CloseWindow');
          await use({ handle: remaining });
        } catch {
          current = null; // already gone
        }
      },

      async go(tab, url) {
        await use(tab);
        await send('WebDriver:Navigate', { url }).catch(() => {}); // an address Firefox cannot load is the scenario's business
      },

      async type(tab, text) {
        await use(tab);
        await send('Marionette:SetContext', { value: 'chrome' });
        try {
          await send('WebDriver:ExecuteScript', { script: 'gURLBar.value = ""; gURLBar.focus();', args: [] });
          const input = elementId(await send('WebDriver:FindElement', { using: 'id', value: 'urlbar-input' }));
          await send('WebDriver:ElementSendKeys', { id: input, text: text + ENTER });
        } finally {
          await send('Marionette:SetContext', { value: 'content' });
        }
      },

      async info(tab) {
        try {
          await use(tab);
          const url = (await send('WebDriver:GetCurrentURL')).value;
          const title = (await send('WebDriver:GetTitle')).value;
          return { url, title };
        } catch {
          return { url: '', title: '' }; // between two pages
        }
      },

      async evaluate(tab, expression) {
        await use(tab);
        return (await send('WebDriver:ExecuteScript', { script: `return (${expression});`, args: [] })).value;
      },

      async click(tab, selector) {
        await use(tab);
        const element = elementId(await send('WebDriver:FindElement', { using: 'css selector', value: selector }));
        await send('WebDriver:ElementClick', { id: element });
      },

      /** PNG bytes. `viewport` is not supported here: the picture has the size of the window. */
      async screenshot(tab) {
        await use(tab);
        return Buffer.from((await send('WebDriver:TakeScreenshot', { full: false })).value, 'base64');
      },

      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
