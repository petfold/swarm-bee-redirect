import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  keccak256,
  namehash,
  dnsEncode,
  toHex,
  fromHex,
  encodeResolveCall,
  decodeResolveResult,
  decodeContenthash,
  lookupContenthash,
} from '../../extension/lib/ens.js';

const text = (s) => new TextEncoder().encode(s);
const word = (n) => n.toString(16).padStart(64, '0');
const abiBytes = (hex) => word(hex.length / 2) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');

/** What UniversalResolver.resolve returns for a given content hash. */
const resolveResult = (contenthashHex) => {
  const inner = word(32) + abiBytes(contenthashHex);
  return '0x' + word(64) + word(0x1234) + abiBytes(inner);
};

const SWARM_REF = '3d354b79aeff22c2328f20279645bdb11ec96bbdf2dd197cc1b519bca389923b';
const SWARM_CONTENTHASH = 'e40101fa011b20' + SWARM_REF;
const IPFS_CONTENTHASH = 'e30101701220e9b06476008348f54804525bd8fb96840c32c0b759c13ff1f15b803c22feba53';

test('keccak256 matches known digests', () => {
  assert.equal(toHex(keccak256(new Uint8Array(0))), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(toHex(keccak256(text('abc'))), '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
  // function selector, and an input longer than one 136-byte block
  assert.equal(toHex(keccak256(text('resolve(bytes,bytes)'))).slice(0, 8), '9061b923');
  assert.equal(toHex(keccak256(text('a'.repeat(200)))).length, 64);
  assert.notEqual(toHex(keccak256(text('a'.repeat(136)))), toHex(keccak256(text('a'.repeat(135)))));
});

test('namehash follows EIP-137', () => {
  assert.equal(toHex(namehash('')), '0'.repeat(64));
  assert.equal(toHex(namehash('eth')), '93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae');
  assert.equal(toHex(namehash('foo.eth')), 'de9b09fd7c5f901e23a3f19fecc54828e9c848539801e86591bd9801b019f84f');
});

test('dnsEncode writes length-prefixed labels', () => {
  assert.equal(toHex(dnsEncode('foo.eth')), '03666f6f0365746800');
  assert.throws(() => dnsEncode('foo..eth'));
});

test('encodeResolveCall wraps contenthash(node) for the Universal Resolver', () => {
  const data = encodeResolveCall('foo.eth');
  assert.ok(data.startsWith('0x9061b923'));
  const body = data.slice(10);
  assert.equal(body.length % 64, 0);
  assert.equal(body.slice(0, 64), word(64)); // offset of `name`
  assert.equal(body.slice(128, 192), word(9)); // length of the DNS-encoded name
  assert.ok(body.includes('bc1c58d1' + toHex(namehash('foo.eth'))));
});

test('decodeResolveResult unwraps the nested bytes', () => {
  assert.equal(toHex(decodeResolveResult(resolveResult(SWARM_CONTENTHASH))), SWARM_CONTENTHASH);
  assert.equal(decodeResolveResult(resolveResult('')).length, 0);
  assert.throws(() => decodeResolveResult('0x' + word(64)));
  assert.throws(() => decodeResolveResult('0x' + word(1e9) + word(0)));
});

test('decodeContenthash tells Swarm from other networks', () => {
  assert.deepEqual(decodeContenthash(fromHex(SWARM_CONTENTHASH)), { protocol: 'swarm', hash: SWARM_REF });
  assert.deepEqual(decodeContenthash(fromHex(IPFS_CONTENTHASH)), { protocol: 'IPFS' });
  assert.deepEqual(decodeContenthash(fromHex('e5010172002408011220')), { protocol: 'IPNS' });
  assert.equal(decodeContenthash(new Uint8Array(0)), null);
  // a Swarm prefix with the wrong length is not a Swarm reference
  assert.deepEqual(decodeContenthash(fromHex('e40101fa011b20' + 'ab'.repeat(31))), { protocol: 'another network' });
});

// ---- lookupContenthash, against fake RPC endpoints

const ok = (result) => ({ result });
const revert = (data) => ({ error: { code: 3, message: 'execution reverted', data } });
/** fetch stand-in: `replies` maps endpoint URL to a JSON-RPC reply, an Error, or a delay wrapper. */
const fakeFetch = (replies) => async (url) => {
  const reply = replies[url];
  if (reply instanceof Error) throw reply;
  return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, ...reply }) };
};
const lookup = (replies) => lookupContenthash('foo.eth', Object.keys(replies), { fetchImpl: fakeFetch(replies) });

test('lookup returns the Swarm reference when endpoints agree', async () => {
  const good = ok(resolveResult(SWARM_CONTENTHASH));
  assert.deepEqual(await lookup({ a: good, b: good, c: good }), { protocol: 'swarm', hash: SWARM_REF });
});

test('lookup ignores a single dissenting endpoint', async () => {
  const good = ok(resolveResult(SWARM_CONTENTHASH));
  const bad = ok(resolveResult('e40101fa011b20' + 'ee'.repeat(32)));
  assert.deepEqual(await lookup({ a: bad, b: good, c: good }), { protocol: 'swarm', hash: SWARM_REF });
});

test('lookup refuses when no two endpoints agree', async () => {
  const one = ok(resolveResult(SWARM_CONTENTHASH));
  const other = ok(resolveResult('e40101fa011b20' + 'ee'.repeat(32)));
  await assert.rejects(lookup({ a: one, b: other }), /different answers/);
});

test('lookup accepts the only endpoint that answers', async () => {
  const good = ok(resolveResult(SWARM_CONTENTHASH));
  assert.deepEqual(await lookup({ a: new Error('offline'), b: good, c: { error: { code: -32005, message: 'rate limited' } } }), {
    protocol: 'swarm',
    hash: SWARM_REF,
  });
  assert.deepEqual(await lookup({ only: good }), { protocol: 'swarm', hash: SWARM_REF });
});

test('lookup rejects when nothing answers', async () => {
  await assert.rejects(lookup({ a: new Error('offline'), b: new Error('offline') }), /no Ethereum RPC endpoint answered/);
  await assert.rejects(lookupContenthash('foo.eth', []), /configured/);
});

test('lookup reports names that are missing, empty, off-chain or elsewhere', async () => {
  const both = (reply) => lookup({ a: reply, b: reply });
  assert.deepEqual(await both(revert('0x77209fe8' + word(32))), { protocol: null, reason: 'not-found' });
  assert.deepEqual(await both(revert('0x556f1830' + word(32))), { protocol: null, reason: 'offchain' });
  assert.deepEqual(await both(revert('0x7b1c461b' + word(0))), { protocol: null, reason: 'no-record' });
  assert.deepEqual(await both(ok(resolveResult(''))), { protocol: null, reason: 'no-record' });
  assert.deepEqual(await both(ok(resolveResult(IPFS_CONTENTHASH))), { protocol: 'IPFS' });
});
