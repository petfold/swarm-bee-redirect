import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTarget, cidToRef, proxyHostOf, beeUrlFor, typedTargetFromSearch, splitGateways, isValidGateway, siteBaseOf, outsideSiteRegex } from '../../extension/lib/target.js';
import { DEFAULTS } from '../../extension/lib/settings.js';

const GATEWAYS = DEFAULTS.gateways;
const parse = (text) => parseTarget(text, GATEWAYS);
const REF = '3d354b79aeff22c2328f20279645bdb11ec96bbdf2dd197cc1b519bca389923b';
const CID = 'bah5acgzahu2uw6no74rmemupeatzmrn5wepms2556lors7gbwum3zi4jsi5q'; // REF as a Swarm manifest CID

test('bare names and references', () => {
  assert.deepEqual(parse('ethonswarm.eth'), { kind: 'ens', id: 'ethonswarm.eth', rest: '/', proxyUrl: null, proxyStyle: null });
  assert.deepEqual(parse('  Meinhard.ETH/a/b?x=1#top '), { kind: 'ens', id: 'meinhard.eth', rest: '/a/b?x=1#top', proxyUrl: null, proxyStyle: null });
  assert.equal(parse('sub.name.eth#/route').rest, '/#/route');
  assert.deepEqual(parse(REF), { kind: 'ref', id: REF, rest: '/', proxyUrl: null, proxyStyle: null });
  assert.equal(parse(REF.toUpperCase() + '/index.html').id, REF);
  assert.equal(parse(REF + REF).kind, 'ref'); // encrypted reference
});

test('bzz:// addresses', () => {
  assert.deepEqual(parse('bzz://meinhard.eth'), { kind: 'ens', id: 'meinhard.eth', rest: '/', proxyUrl: null, proxyStyle: null });
  assert.equal(parse('BZZ://meinhard.eth/img/a.png').rest, '/img/a.png');
  assert.equal(parse(`bzz://${REF}/docs/`).id, REF);
  assert.equal(parse('bzz:meinhard.eth').id, 'meinhard.eth');
});

test('http(s) addresses on .eth hosts', () => {
  assert.deepEqual(parse('http://ethonswarm.eth/'), { kind: 'ens', id: 'ethonswarm.eth', rest: '/', proxyUrl: null, proxyStyle: null });
  assert.equal(parse('https://ethonswarm.eth/a?b=1#/settings').rest, '/a?b=1#/settings');
});

test('web proxies that carry the name in the host', () => {
  assert.deepEqual(parse('https://ethonswarm.eth.limo/#/settings'), {
    kind: 'ens',
    id: 'ethonswarm.eth',
    rest: '/#/settings',
    proxyUrl: 'https://ethonswarm.eth.limo/#/settings',
    proxyStyle: 'sub',
  });
  assert.equal(parse('https://meinhard.eth.link/x').id, 'meinhard.eth');
  assert.equal(parse('https://meinhard.bzz.link/x').id, 'meinhard.eth'); // bzz.link adds ".eth" itself
  assert.equal(parse('https://meinhard.bzz.limo/').id, 'meinhard.eth');
  assert.equal(parse('https://sub.meinhard.eth.limo/').id, 'sub.meinhard.eth');
  // typed without a scheme: an explicit request, so not treated as a proxy link
  assert.equal(parse('ethonswarm.eth.limo').proxyUrl, null);
  assert.equal(parse('ethonswarm.eth.limo').id, 'ethonswarm.eth');
});

test('Swarm CIDs on a proxy host', () => {
  assert.equal(cidToRef(CID), REF);
  assert.deepEqual(parse(`https://${CID}.bzz.link/a.html`), { kind: 'ref', id: REF, rest: '/a.html', proxyUrl: `https://${CID}.bzz.link/a.html`, proxyStyle: 'sub' });
  // a damaged CID is not a CID, and never the ENS name "bah5….eth"
  assert.equal(cidToRef(CID.slice(0, -1)), null);
  assert.equal(cidToRef(CID.slice(0, -1) + 'r'), null);
  assert.equal(cidToRef('bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi'), null); // an IPFS CID
  assert.equal(parse(`https://${CID.slice(0, -1)}.bzz.link/`), null);
});

test('web proxies that carry the name in the path', () => {
  assert.deepEqual(parse('https://api.gateway.ethswarm.org/bzz/meinhard.eth/img/a.png?x=1'), {
    kind: 'ens',
    id: 'meinhard.eth',
    rest: '/img/a.png?x=1',
    proxyUrl: 'https://api.gateway.ethswarm.org/bzz/meinhard.eth/img/a.png?x=1',
    proxyStyle: 'path',
  });
  assert.equal(parse(`https://bzz.link/bzz/${REF}`).rest, '/');
  assert.equal(parse(`https://bzz.link/bzz/${REF}`).id, REF);
  assert.equal(parse('https://bzz.link/'), null);
  assert.equal(parse('https://api.gateway.ethswarm.org/stamps'), null);
});

test('things that are not Swarm addresses', () => {
  for (const text of [
    '',
    'example.com',
    'https://example.com/?q=foo.eth',
    'https://foo.eth.evil.com/',
    'https://foo.eth@evil.com/',
    'https://user:pw@foo.eth.limo/', // credentials
    'https://foo.eth.limo:8443/', // not the public proxy
    'https://eth.limo/',
    'eth',
    '.eth',
    'foo..eth',
    'foo bar.eth',
    'abc123', // too short to be a reference
    'https://xn--mnchen-3ya.eth.limo/', // punycode: would hash to a different name
    'xn--mnchen-3ya.eth',
    'ab--cd.eth',
    'a'.repeat(64) + '.eth', // label too long for DNS, and also not a 64-hex reference
  ]) {
    assert.equal(parse(text), null, text);
  }
});

test('proxyHostOf recognises links to the configured proxies', () => {
  assert.equal(proxyHostOf('https://xn--mnchen-3ya.eth.limo/a', GATEWAYS), 'xn--mnchen-3ya.eth.limo');
  assert.equal(proxyHostOf('https://bzz.link/bzz/whatever', GATEWAYS), 'bzz.link');
  assert.equal(proxyHostOf('https://evil.com/?x=.eth.limo', GATEWAYS), null);
  assert.equal(proxyHostOf('javascript:alert(1)//.eth.limo', GATEWAYS), null);
  assert.equal(proxyHostOf('not a url', GATEWAYS), null);
});

test('beeUrlFor builds the /bzz/ address', () => {
  assert.equal(beeUrlFor('http://localhost:1633', 'meinhard.eth'), 'http://localhost:1633/bzz/meinhard.eth/');
  assert.equal(beeUrlFor('http://localhost:1633/', REF, '/a/b?x#y'), `http://localhost:1633/bzz/${REF}/a/b?x#y`);
});

test('typedTargetFromSearch finds address-bar text inside a search URL', () => {
  assert.equal(typedTargetFromSearch('https://www.google.com/search?q=ethonswarm.eth&sourceid=chrome'), 'ethonswarm.eth');
  assert.equal(typedTargetFromSearch('https://duckduckgo.com/?q=bzz%3A%2F%2Fmeinhard.eth%2Fa&ia=web'), 'bzz://meinhard.eth/a');
  assert.equal(typedTargetFromSearch(`https://search.brave.com/search?q=bzz%3A%2F%2F${REF}`), `bzz://${REF}`);
  assert.equal(typedTargetFromSearch('https://www.google.com/search?q=what+is+vitalik.eth'), null);
  assert.equal(typedTargetFromSearch(`https://www.google.com/search?q=${REF}`), null); // any kind of hash
  assert.equal(typedTargetFromSearch('https://www.google.com/search?q=https%3A%2F%2Ffoo.eth%2F'), null);
  assert.equal(typedTargetFromSearch('chrome://newtab/?q=foo.eth'), null);
});

test('typedTargetFromSearch accepts the "bzz" keyword when the browser searched for it', () => {
  assert.equal(typedTargetFromSearch('https://www.google.com/search?q=bzz+meinhard.eth'), 'meinhard.eth');
  assert.equal(typedTargetFromSearch('https://duckduckgo.com/?q=%20bzz%20%20bzz%3A%2F%2Fmeinhard.eth%2Fa'), 'bzz://meinhard.eth/a');
  assert.equal(typedTargetFromSearch(`https://search.brave.com/search?q=bzz+${REF}`), REF);
  assert.equal(typedTargetFromSearch('https://www.google.com/search?q=bzz+token+price'), null);
  assert.equal(typedTargetFromSearch('https://www.google.com/search?q=bzz+price'), null);
});

test('addresses outside a site folder on the Bee node', () => {
  const bee = 'http://localhost:1633';
  assert.equal(siteBaseOf(`${bee}/bzz/${REF}/a/b.html?x#y`, bee + '/'), `${bee}/bzz/${REF}/`);
  assert.equal(siteBaseOf(`${bee}/bzz/meinhard.eth`, bee), `${bee}/bzz/meinhard.eth/`);
  assert.equal(siteBaseOf(`${bee}/bzz/`, bee), null);
  assert.equal(siteBaseOf(`${bee}/health`, bee), null);
  assert.equal(siteBaseOf(`http://localhost:16330/bzz/${REF}/`, bee), null);

  const outside = new RegExp(outsideSiteRegex(bee + '/'));
  const tail = (path) => outside.exec(bee + path)?.[1];
  assert.equal(tail('/public/nodes.json?v=1'), 'public/nodes.json?v=1');
  assert.equal(tail('/'), '');
  assert.equal(tail('/bundle.js'), 'bundle.js');
  assert.equal(tail('/bzzz/x'), 'bzzz/x');
  assert.equal(tail('/bzz'), 'bzz');
  assert.equal(tail(`/bzz/${REF}/public/nodes.json`), undefined);
  assert.equal(outside.exec('http://localhost:16330/x'), null);
  assert.equal(outside.exec('http://localhostx1633/x'), null);
});

test('proxy list entries', () => {
  assert.deepEqual(splitGateways(GATEWAYS), { sub: ['eth.limo', 'eth.link', 'bzz.link', 'bzz.limo'], path: ['bzz.link', 'api.gateway.ethswarm.org'] });
  assert.ok(isValidGateway('eth.limo') && isValidGateway('api.gateway.ethswarm.org/bzz'));
  assert.ok(!isValidGateway('https://eth.limo') && !isValidGateway('eth.limo/') && !isValidGateway('limo'));
});
