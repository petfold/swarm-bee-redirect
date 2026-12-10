# Privacy policy for Swarm Bee Redirect

Last changed: 10 December 2026

Swarm Bee Redirect is a browser extension that opens Swarm sites through your
own Bee node. Its author receives no data from it: the extension has no server,
no analytics, no advertising and no user accounts.

## What leaves your computer

**The `.eth` names you open.** To find out where a name such as `swarm.eth`
points, the extension asks Ethereum RPC endpoints for the name's content record.
Each endpoint that is asked sees the name and your IP address. The extension
sends nothing else with the request.

The endpoints set at installation are public services run by other parties:

- `https://ethereum-rpc.publicnode.com`
- `https://eth.drpc.org`
- `https://mainnet.gateway.tenderly.co`

Each has its own privacy policy. You can replace them in the options, for
instance with an Ethereum node of your own, and then no outside party sees the
names.

A name is looked up only when you open it: by typing it, by using the `bzz`
keyword or the toolbar button, or by following a link to it or to a web proxy
for it. Addresses of other websites are never sent anywhere.

**Web proxies, when you choose them.** If you tell the extension to keep using a
web proxy such as `eth.limo`, or click *Open on eth.limo instead*, your browser
loads that proxy as it would without the extension.

## What stays on your computer

- **Requests to your Bee node.** The sites themselves are loaded from the Bee
  node in your settings, `http://localhost:1633` unless you change it.
- **Your settings** (Bee address, proxy list, RPC endpoints, switches) are kept
  in the browser's extension storage on your device.
- **Recent lookups** are remembered in the browser's session storage to avoid
  asking twice. They are gone when the browser closes.

The extension keeps no browsing history and does not read the content of the
pages you visit. Its script on web pages only notices clicks on `bzz://` links.

## Data sharing

No data is sold or passed to anyone, other than the lookups described above.

## Changes and contact

Changes to this policy appear in this file. Questions and reports:
<https://github.com/petfold/swarm-bee-redirect/issues>
