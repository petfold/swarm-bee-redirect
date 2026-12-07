# Swarm Bee Redirect

A browser extension that opens Swarm sites through your own Bee node instead of
a web proxy. It is built for Chromium-based browsers and tested in Brave and
Chromium; Chrome and Edge use the same extension platform. There is no Firefox
version.

| You type, click or follow | The tab ends up at |
| --- | --- |
| `ethonswarm.eth` or `ethonswarm.eth/` | `http://localhost:1633/bzz/<reference>/` |
| `bzz://meinhard.eth/page.html` | `http://localhost:1633/bzz/<reference>/page.html` |
| `bzz://<64-hex reference>` | `http://localhost:1633/bzz/<reference>/` |
| `https://ethonswarm.eth.limo/` (also `eth.link`, `bzz.link`, `bzz.limo`) | the same, after asking once |
| `https://api.gateway.ethswarm.org/bzz/meinhard.eth/` | the same, after asking once |

Path, query and `#fragment` are carried over.

## Install

1. Open `chrome://extensions` (or `brave://extensions`).
2. Switch on **Developer mode**.
3. Click **Load unpacked** and choose the `extension` folder of this project.

After changing the code, press the reload arrow on the extension's card.

**Brave:** Brave has its own handling for `.eth` addresses, which looks every
name up through a third-party server and cannot open Swarm sites. The extension
works with any setting, but it is cleaner switched off:
`brave://settings/web3` → *Resolve Ethereum Name Service (ENS) domain names* →
**Disabled**.

## Use

- **Address bar:** type `name.eth`, `name.eth/`, or `bzz://name.eth`. Browsers
  treat the first and last as a web search; the extension replaces the search
  page with the site. Typing `name.eth/` with the slash skips the search.
- **Keyword:** type `bzz`, press Tab, then a name, `bzz://` address or reference.
- **Toolbar button:** a box for the same, plus whether your Bee node answers.
- **Links:** `bzz://` links on web pages work, and so do links to web proxies.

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
- Site assets with absolute paths (`/style.css`) do not work under `/bzz/<reference>/`;
  that is a property of path-based hosting.

## Permissions

- Host access to `.eth` addresses, the listed proxies and `localhost`: to redirect
  those addresses and to reach Bee. Proxies, Bee addresses or RPC endpoints you
  add in the options are requested when you save.
- A content script on all pages: only to make `bzz://` links clickable. It does
  nothing on pages without such links.
- `webNavigation`: to notice a typed name that became a search, and `bzz://`
  addresses the browser could not open.

## Tests

```sh
npm test            # unit tests, no network
npm run test:e2e    # real headless browser; needs Bee on localhost:1633 and internet
```

`BROWSER=/path/to/browser` picks the browser for the end-to-end run (Brave by
default); see the top of `test/e2e/run.mjs` for the other switches.

## Licence

[MIT](LICENSE)
