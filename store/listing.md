# Store submission texts

Texts to paste into the Chrome Web Store and addons.mozilla.org forms. The
package to upload comes from `npm run pack`.

- Homepage and support: <https://github.com/petfold/swarm-bee-redirect>
- Privacy policy: <https://github.com/petfold/swarm-bee-redirect/blob/main/PRIVACY.md>
- Licence: MIT
- Category: Chrome "Developer Tools" or "Tools"; Firefox "Other"

## Name

Swarm Bee Redirect

## Short description

Chrome Web Store (132 characters at most) and Firefox summary:

> Opens .eth names, bzz:// links and Swarm web-proxy links directly through your own Bee node.

## Long description

```text
Swarm Bee Redirect opens Swarm sites through your own Bee node instead of a web proxy.

Swarm is a decentralised storage network. Sites stored on it are usually reached through a web proxy such as eth.limo or bzz.link, which means a third party serves the site to you. If you run a Bee node, for example with Swarm Desktop, this extension loads the same sites from your node.

WHAT IT DOES

• Type name.eth in the address bar, and the site opens from your Bee node.
• Type "bzz", a space, and a name or Swarm reference.
• Click bzz:// links on any web page; browsers cannot open them by themselves.
• Follow a link to a web proxy (eth.limo, eth.link, bzz.link, bzz.limo, api.gateway.ethswarm.org), and the extension asks once whether such links should load from your node instead.
• The toolbar button has a box for a name or address and shows whether your Bee node is answering.

HOW IT WORKS

The extension looks up the name's content record in ENS, the Ethereum Name Service, takes the Swarm reference from it, and sends the tab to your Bee node. It asks three Ethereum RPC endpoints at once and accepts an answer when two agree. Names that point to IPFS or have no site are left to the proxy, with an explanation.

WHAT YOU NEED

A running Bee node on this computer. The extension expects it at http://localhost:1633; you can change the address in the options. Without a running node, proxy links keep working through the proxy.

PRIVACY

The .eth names you open are sent to the Ethereum RPC endpoints for the lookup. Three public endpoints are set at the start, and you can replace them with your own node in the options. Nothing is sent to the author of the extension. There is no analytics and no account.

CAUTION

Sites opened through the Bee port all share one browser origin, so a site can read data that another Swarm site stored in the browser. Open sites you trust.

Source code and issue tracker: https://github.com/petfold/swarm-bee-redirect
```

## Chrome Web Store: privacy practices

### Single purpose

> Open Swarm sites (.eth names, bzz:// addresses and links to Swarm web proxies) through the user's own Bee node.

### Permission justifications

**declarativeNetRequestWithHostAccess**

> Redirects navigations to .eth hosts and to the listed Swarm web proxies to the extension's resolver page, which looks the name up and sends the tab to the user's Bee node. A per-tab rule also keeps root-relative addresses of a Swarm site (such as /style.css) inside that site's folder on the Bee node. Rules apply only to hosts the extension has access to.

**webNavigation**

> Browsers do not know the .eth ending or the bzz: scheme, so typed addresses become a web search or a failed navigation. The extension watches top-level navigations to notice a search page generated from a typed .eth name or bzz:// address, and failed bzz:// navigations, and opens the address through the Bee node. It also needs to know which tab currently shows a Swarm site, for the per-tab rule. No navigation data is stored or sent anywhere.

**storage**

> Keeps the user's settings (Bee node address, proxy list, RPC endpoints, switches) and, for the browser session only, recent name lookups and the answer to the "replace proxy links?" question.

**Host permissions** (`*.eth`, `*.eth.limo`, `*.eth.link`, `*.bzz.link`, `*.bzz.limo`, `api.gateway.ethswarm.org`, `localhost`, `127.0.0.1`)

> The .eth hosts and the listed web proxies are the addresses the extension redirects; redirect rules need host access to them. localhost and 127.0.0.1 are where the user's Bee node runs: the extension checks that the node answers and redirects site requests on it.

**Optional host permission** (`*://*/*`)

> Requested only for hosts the user enters in the options: a Bee node at another address, another web proxy, or another Ethereum RPC endpoint. The browser asks the user when they press Save, and only for those hosts. Nothing is requested at installation.

**Content script on all pages**

> Web pages on any site can contain bzz:// links, and a browser does nothing when one is clicked. The script listens for clicks, and when the clicked link starts with bzz: it asks the extension to open it. It reads nothing else from the page, changes nothing on it, and sends nothing for other links.

**Remote code**

> No. All code is in the package. The extension loads no scripts from the network and uses no eval.

### Data usage

Tick **Web history** only, with this explanation:

> The .eth names the user opens are sent to Ethereum RPC endpoints to look up where the name points. The endpoints are public services by default and can be replaced by the user. No other addresses are sent, and the developer receives nothing.

Then certify all three statements: data is not sold, is not used for purposes
unrelated to the single purpose, and is not used for creditworthiness or lending.

## addons.mozilla.org

- **Data collection:** already declared in the manifest as *browsing activity*.
  The explanation above serves if the form asks for one.
- **Source code:** none to upload; the package is not minified or built.

### Notes to the reviewer

```text
The extension needs a Bee node (https://github.com/ethersphere/bee, or Swarm Desktop) on http://localhost:1633 to load sites. Without one it can still be checked: open http://vitalik.eth/ to see the "not on Swarm yet" page, or http://swarm.eth/ to see the "Bee node is not answering" page.

With a node running, try: swarm.eth/ in the address bar, the keyword "bzz meinhard.eth", and https://ethonswarm.eth.limo/ (asks once whether proxy links should load from the Bee node).

No build step: the package is the source. lib/ens.js contains its own keccak-256 and ABI code, so there are no third-party libraries.
```

## Screenshots

In `store/screenshots`, 1280×800 as the Chrome Web Store asks, except the popup.
Retake them with `SHOTS=store/screenshots SHOT_SIZE=1280x800 npm run test:e2e`.

| File | Shows | Caption |
| --- | --- | --- |
| `01-site.png` | swarm.eth loaded from the Bee node | A Swarm site loaded from your own Bee node |
| `02-ask.png` | the proxy question | Asks once whether proxy links should load from your node |
| `03-not-swarm.png` | a name that points to IPFS | Names that are not on Swarm are explained, with a way on |
| `04-bee-down.png` | Bee not running | Tells you when your Bee node is not answering |
| `06-options.png` | the options page | Bee address, proxies and RPC endpoints are yours to set |
| `05-popup.png` | the toolbar popup (340×230, Firefox only) | Open a name from the toolbar |

They come from a headless browser, so none shows the address bar.
