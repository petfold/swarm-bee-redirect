// Turns whatever the user typed, clicked or navigated to into "what should Bee serve".
// Pure functions only, so they can be unit-tested outside the browser.

// One ASCII label of a normalised ENS name: lower-case letters, digits, hyphens,
// optional leading underscores, and no "--" in positions 3-4. That last rule
// also rejects punycode ("xn--…"): hashing the ASCII form of an international
// name would look up a different name than the one the link means.
const LABEL = '(?!.{2}--)_*[a-z0-9-]+';
const NAME_RE = new RegExp(`^(?:${LABEL}\\.)+eth$`);
const REF_RE = /^(?:[0-9a-f]{64}){1,2}$/; // plain or encrypted Swarm reference
const CID_LABEL_RE = /^bah5[a-z2-7]+$/;
const GATEWAY_RE = /^(?:[a-z0-9-]+\.)+[a-z0-9-]+(?:\/bzz)?$/;
const MAX_DNS_LABEL = 63;

export const isValidGateway = (entry) => GATEWAY_RE.test(entry);

const isEnsName = (name) => NAME_RE.test(name) && name.split('.').every((label) => label.length <= MAX_DNS_LABEL);

/**
 * Splits the configured proxy list into the two URL shapes proxies use:
 *   sub:  name.eth.limo, name.bzz.link        (entry "eth.limo", "bzz.link")
 *   path: api.gateway.ethswarm.org/bzz/name   (entry "api.gateway.ethswarm.org/bzz")
 */
export function splitGateways(gateways) {
  const sub = [];
  const path = [];
  for (const entry of gateways) {
    if (entry.endsWith('/bzz')) path.push(entry.slice(0, -4));
    else sub.push(entry);
  }
  return { sub, path };
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

/** Decodes a Swarm CID (the 61-character `bah5…` subdomain form) to a hex reference, or null. */
export function cidToRef(label) {
  if (!/^b[a-z2-7]{60}$/.test(label)) return null;
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (const char of label.slice(1)) {
    buffer = ((buffer << 5) | BASE32.indexOf(char)) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  if (buffer & ((1 << bits) - 1)) return null; // non-zero padding: not a canonical CID
  // CIDv1, swarm-manifest (0xfa) or swarm-feed (0xfb), keccak-256, 32 bytes
  const [version, codec, codecHigh, hashFn, hashLen] = bytes;
  if (version !== 1 || (codec !== 0xfa && codec !== 0xfb) || codecHigh !== 1 || hashFn !== 0x1b || hashLen !== 0x20) return null;
  return bytes
    .slice(5, 37)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function identify(host, subGateways) {
  if (REF_RE.test(host)) return { kind: 'ref', id: host };
  if (isEnsName(host)) return { kind: 'ens', id: host };
  for (const gateway of subGateways) {
    if (!host.endsWith('.' + gateway)) continue;
    const label = host.slice(0, -gateway.length - 1);
    // A bah5… label is a CID and nothing else; a broken one is never the name "bah5….eth".
    if (CID_LABEL_RE.test(label)) {
      const ref = cidToRef(label);
      return ref ? { kind: 'ref', id: ref, viaProxy: true } : null;
    }
    // name.eth.limo -> name.eth, and name.bzz.link -> name.eth (that proxy adds ".eth" itself)
    return isEnsName(label + '.eth') ? { kind: 'ens', id: label + '.eth', viaProxy: true } : null;
  }
  return null;
}

/**
 * Accepts
 *   name.eth[/path]                         http(s)://name.eth[/path]
 *   bzz://name.eth[/path]                   bzz://<reference>[/path]
 *   <64 or 128 hex reference>[/path]        http(s)://name.<proxy>[/path]
 *   http(s)://<path proxy>/bzz/<name or reference>[/path]
 *
 * @returns {{kind: 'ens'|'ref', id: string, rest: string, proxyUrl: string|null,
 *            proxyStyle: 'sub'|'path'|null} | null}
 *   `rest` always starts with "/" and carries path, query and fragment.
 *   `proxyUrl` is set when the input was a link to one of the configured web proxies.
 */
export function parseTarget(text, gateways) {
  const input = String(text ?? '').trim();
  if (!input) return null;
  const { sub, path } = splitGateways(gateways);

  if (/^https?:\/\//i.test(input)) {
    let url;
    try {
      url = new URL(input);
    } catch {
      return null;
    }
    // A proxy on another port, or a URL carrying credentials, is not one of these links.
    if (url.port || url.username || url.password) return null;
    const host = url.hostname;
    const tail = url.search + url.hash;

    if (path.includes(host)) {
      const match = /^\/bzz\/([^/]+)(\/.*)?$/.exec(url.pathname);
      const id = match && identify(match[1].toLowerCase(), []);
      return id ? { kind: id.kind, id: id.id, rest: (match[2] ?? '/') + tail, proxyUrl: url.href, proxyStyle: 'path' } : null;
    }
    const id = identify(host, sub);
    if (!id) return null;
    return {
      kind: id.kind,
      id: id.id,
      rest: url.pathname + tail,
      proxyUrl: id.viaProxy ? url.href : null,
      proxyStyle: id.viaProxy ? 'sub' : null,
    };
  }

  const body = input.replace(/^bzz:\/*/i, '');
  const cut = body.search(/[/?#]/);
  const host = (cut < 0 ? body : body.slice(0, cut)).toLowerCase();
  let rest = cut < 0 ? '/' : body.slice(cut);
  if (rest[0] !== '/') rest = '/' + rest;
  const id = identify(host, sub);
  return id ? { kind: id.kind, id: id.id, rest, proxyUrl: null, proxyStyle: null } : null;
}

/** The hostname of `url` if it is a link to one of the configured web proxies, else null. */
export function proxyHostOf(url, gateways) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const { sub, path } = splitGateways(gateways);
  const host = parsed.hostname;
  return path.includes(host) || sub.some((gateway) => host.endsWith('.' + gateway)) ? host : null;
}

/** The Bee URL for a name or reference, e.g. http://localhost:1633/bzz/<id>/index.html */
export const beeUrlFor = (beeUrl, id, rest = '/') => `${beeUrl.replace(/\/+$/, '')}/bzz/${id}${rest}`;

/**
 * The folder of the Swarm site that `url` shows on the Bee node at `beeUrl`,
 * e.g. "http://localhost:1633/bzz/<id>/", or null when `url` is not such a page.
 */
export function siteBaseOf(url, beeUrl) {
  const prefix = `${beeUrl.replace(/\/+$/, '')}/bzz/`;
  if (!String(url).startsWith(prefix)) return null;
  const id = /^[^/?#]+/.exec(url.slice(prefix.length))?.[0];
  return id ? `${prefix}${id}/` : null;
}

/**
 * A regular expression (RE2, no look-ahead) for every address on the Bee node
 * that is not under /bzz/; group 1 is what follows the node's address and "/".
 * A site asks for such an address when it names its files from the root
 * ("/style.css"), which under /bzz/<id>/ points outside the site.
 */
export function outsideSiteRegex(beeUrl) {
  const bee = beeUrl.replace(/\/+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `^${bee}/(|[^b].*|b|b[^z].*|bz|bz[^z].*|bzz|bzz[^/].*)$`;
}

/**
 * Finds address-bar text that the browser turned into a web search (…?q=name.eth
 * or …?q=bzz://…). A bare hex string is left alone: it may be any kind of hash.
 * Text that starts with the "bzz" keyword and a space also counts: the browser
 * searches for it when the keyword did not take, for instance after a leading space.
 */
export function typedTargetFromSearch(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  for (const value of parsed.searchParams.values()) {
    const keyword = /^\s*bzz\s+(\S+)\s*$/i.exec(value);
    const text = keyword ? keyword[1] : value.trim();
    if (/\s/.test(text) || /^https?:/i.test(text)) continue;
    const target = parseTarget(text, []);
    if (target && (keyword || target.kind === 'ens' || /^bzz:\/\//i.test(text))) return text;
  }
  return null;
}
