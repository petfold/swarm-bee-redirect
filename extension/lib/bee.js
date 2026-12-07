// How the extension's pages put questions to the Bee node: through the
// background, never with a request of their own. Firefox holds a request that a
// tab makes to this computer behind a permission prompt ("… wants to access
// other apps and services on this device") whenever the tab last showed a public
// site. Requests made by the background are not held. See background.js.

async function ask(message, fallback) {
  try {
    return (await chrome.runtime.sendMessage(message)) ?? fallback;
  } catch {
    return fallback;
  }
}

/** `{ reachable, version }` for the Bee node in the settings; `version` is null when it could not be read. */
export const beeHealth = () => ask({ type: 'bee-health' }, { reachable: false, version: null });

/** Whether Bee's own ENS resolver can serve this name (it cannot for every .eth name). */
export const beeServesName = (name) => ask({ type: 'bee-serves-name', name }, false);
