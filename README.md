# Swarm Bee Redirect

A browser extension that opens Swarm sites through your own Bee node instead of
a web proxy. The same `extension` folder works in Chromium-based browsers and in
Firefox. It is tested in Brave, Chromium and Firefox; Chrome and Edge use the
same extension platform as Chromium.

| You type, click or follow | The tab ends up at |
| --- | --- |
| `ethonswarm.eth` or `ethonswarm.eth/` | `http://localhost:1633/bzz/<reference>/` |
| `bzz://meinhard.eth/page.html` | `http://localhost:1633/bzz/<reference>/page.html` |
| `bzz://<64-hex reference>` | `http://localhost:1633/bzz/<reference>/` |
| `https://ethonswarm.eth.limo/` (also `eth.link`, `bzz.link`, `bzz.limo`) | the same, after asking once |
| `https://api.gateway.ethswarm.org/bzz/meinhard.eth/` | the same, after asking once |

Path, query and `#fragment` are carried over.

## Install

The extension is not in the browser stores yet. Download
`swarm-bee-redirect-<version>.zip` from the
[latest release](https://github.com/petfold/swarm-bee-redirect/releases/latest)
and follow the steps for your browser. To work on the code instead, clone the
repository and use its `extension` folder wherever the steps say "folder" or
"zip".

### Chrome, Chromium, Brave, Edge (version 121 or later)

1. Unzip the downloaded file into a folder that you will keep; the browser
   loads the extension from there every time it starts.
2. Open `chrome://extensions` (or `brave://extensions`).
3. Switch on **Developer mode**.
4. Click **Load unpacked** and choose that folder.

To update, download the new zip, unzip it over the same folder, and press the
reload arrow on the extension's card.

**Brave:** Brave has its own handling for `.eth` addresses, which looks every
name up through a third-party server and cannot open Swarm sites. The extension
works with any setting, but it is cleaner switched off:
`brave://settings/web3` → *Resolve Ethereum Name Service (ENS) domain names* →
**Disabled**.

### Firefox (version 140 or later)

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and choose the downloaded zip.

A temporary add-on is removed when Firefox closes, so these two steps are needed
after every start. Release versions of Firefox install an add-on for good only
when Mozilla has signed it, which this project has not had done yet. Firefox
Developer Edition, Nightly and ESR can install it for good without a signature:
set `xpinstall.signatures.required` to `false` in `about:config`, then use
*Install Add-on From File…* in `about:addons`.

To make Firefox treat a typed `name.eth` as an address instead of searching for
it, open `about:config` and add the boolean setting
`browser.fixup.domainsuffixwhitelist.eth` with the value `true`.

## Use

- **Address bar:** type `name.eth`, `name.eth/`, or `bzz://name.eth`. See the
  table below for which of these the browser searches the web for first.
- **Keyword:** type `bzz`, a space, then a name, `bzz://` address or reference.
- **Toolbar button:** a box for the same, plus whether your Bee node answers.
- **Links:** `bzz://` links on web pages work, and so do links to web proxies.

### Typed text that the browser searches for

The address bar decides by itself whether text is an address or a search, before
any extension is asked. It goes by built-in lists of domain endings and schemes,
and an extension cannot add `.eth` or `bzz:` to them. When the browser decides
"search", the text goes to your search engine; the extension then replaces the
results page with the site.

| Typed | Chromium, Chrome | Brave | Firefox |
| --- | --- | --- | --- |
| `name.eth` | searched first | opens directly | searched first |
| `bzz://name.eth` | searched first | searched first | opens directly |
| `name.eth/` or `http://name.eth` | opens directly | opens directly | opens directly |
| `bzz name.eth` (the keyword) | opens directly | opens directly | opens directly |

So the trailing slash and the keyword never reach a search engine. Chromium also
remembers a name once it has been opened as an address, and offers it as an
address from then on. For Firefox, see the `about:config` setting under
[Install](#install). Switch off *catch typed names* in the options if you want
such searches left alone.

### Web proxies

The first time you follow a link to a web proxy of a Swarm site, the extension
asks whether proxy links should load directly from your Bee node. The answer
applies to all later proxy links. Tick **Remember this decision** to keep it;
otherwise it lasts until the browser is closed. Change it at any time in the
options.

Sites on a proxy that are *not* stored on Swarm (most `eth.limo` sites are on
IPFS) are never touched. If your Bee node is not running, proxy links stay on
the proxy.

### Options

Bee node address, what to do with proxy links, the list of proxies, the Ethereum
RPC endpoints used for name lookups, and two switches (keep the name in the
address; catch typed names).

## How names are looked up

The extension asks the [ENS Universal Resolver](https://docs.ens.domains/resolvers/universal/)
for the name's content record, takes the Swarm reference out of it, and sends
the tab to `/bzz/<reference>/` on your Bee node. It asks three public Ethereum
RPC endpoints at once and accepts an answer when two agree. Those endpoints see
which names you open; put your own node in the options to avoid that.

**Why not let Bee look the name up?** Bee 2.8.3 only reads the original ENS
registry. Names managed by ENSv2 (live since late October 2026) are not in it,
so Bee answers `name is not registered` for them, for example `ethonswarm.eth`.
This is fixed upstream ([bee#5680](https://github.com/ethersphere/bee/issues/5680),
[bee#5681](https://github.com/ethersphere/bee/pull/5681)) and is in the 2.8.4
release candidates. Going by reference is also much faster: Bee resolves a name
again for every single request (about 1.9 s each here, against 2 ms by reference;
reported as [bee#5740](https://github.com/ethersphere/bee/issues/5740)).
The *keep the name* option gives `…/bzz/name.eth/` anyway when Bee can resolve it.

## Limits and cautions

- **Sites share an origin with your Bee API.** Everything under
  `http://localhost:1633` is one origin to the browser, so a site opened there
  can call the Bee API (use your postage stamps, for instance) and read data
  that other Swarm sites stored in the browser. This is true of browsing through
  the Bee port in general, not only through this extension. Open sites you trust.
- Only ASCII `.eth` names. International and emoji names are left to the proxy.
- Names whose records are kept off-chain (CCIP-Read) are not followed.

### Sites that name their files from the root

A site under `/bzz/<reference>/` that asks for `/style.css` or links to `/about`
would get an address outside its own folder, which Bee answers with a 404. While
a tab shows a Swarm site, the extension sends every address on the Bee node that
is not under `/bzz/` back into that site's folder. Two things follow from this:

- A site in such a tab cannot call the rest of the Bee API (`/stamps`, `/bytes`
  and so on); only `/bzz/…` addresses pass. Requests from a site's service
  worker are not covered.
- Typing a Bee API address such as `localhost:1633/health` into a tab that shows
  a Swarm site opens that path inside the site. Use a new tab.

## Permissions

- Host access to `.eth` addresses, the listed proxies and `localhost`: to redirect
  those addresses and to reach Bee. Proxies, Bee addresses or RPC endpoints you
  add in the options are requested when you save.
- A content script on all pages: only to make `bzz://` links clickable. It does
  nothing on pages without such links.
- `webNavigation`: to notice a typed name that became a search, and `bzz://`
  addresses the browser could not open.

If addresses stop being redirected, the extension has probably lost its host
access (Firefox: `about:addons` → the extension → *Permissions*; Chromium: the
extension's *Site access* setting). Pressing **Save** in the options asks for it
again.

For Firefox, the manifest declares that the extension transmits *browsing
activity*: the `.eth` names you open go to the Ethereum RPC endpoints for the
lookup. Nothing is sent to the author of the extension.

## Packaging

```sh
npm run pack                # dist/swarm-bee-redirect-<version>.zip
```

The zip holds the contents of the `extension` folder with `manifest.json` at the
top level. The Chrome Web Store and addons.mozilla.org take the same file. Raise
`version` in `extension/manifest.json` before every new submission.

## Tests

```sh
npm test                    # unit tests, no network
npm run test:e2e            # headless Brave; needs Bee on localhost:1633 and internet
npm run test:e2e:firefox    # the same scenarios in headless Firefox
```

`BROWSER=/path/to/browser` picks another browser for the end-to-end run; see the
top of `test/e2e/run.mjs` for the other switches. Chromium-based browsers are
driven over the DevTools protocol, where the address bar is out of reach, so
typed text is imitated there. Firefox is driven over Marionette, and there the
text really is typed into the address bar.

## Licence

[MIT](LICENSE)
