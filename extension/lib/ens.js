// ENS content-hash lookup through the ENS Universal Resolver, with no dependencies.
//
// Bee's built-in resolver only reads the original ENS registry, so it reports
// "name is not registered" for names whose records live elsewhere. The Universal
// Resolver answers for every kind of on-chain .eth name, so the extension asks it
// directly and hands Bee the Swarm reference.

/** ENS Universal Resolver on Ethereum mainnet (same address the viem library ships). */
export const UNIVERSAL_RESOLVER = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';

const SELECTOR_RESOLVE = '9061b923'; // resolve(bytes name, bytes data)
const SELECTOR_CONTENTHASH = 'bc1c58d1'; // contenthash(bytes32 node)
const ERROR_RESOLVER_NOT_FOUND = '0x77209fe8'; // ResolverNotFound(bytes)
const ERROR_OFFCHAIN_LOOKUP = '0x556f1830'; // OffchainLookup(...), i.e. CCIP-Read

// ---------------------------------------------------------------- keccak-256

const MASK64 = (1n << 64n) - 1n;
const ROUND_CONSTANTS = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
// Rotation offsets, indexed x + 5y.
const ROTATIONS = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];

const rotl = (v, n) => (n === 0 ? v : ((v << BigInt(n)) | (v >> BigInt(64 - n))) & MASK64);

/** @param {Uint8Array} bytes @returns {Uint8Array} 32-byte digest */
export function keccak256(bytes) {
  const rate = 136;
  const padded = new Uint8Array(bytes.length + rate - (bytes.length % rate));
  padded.set(bytes);
  padded[bytes.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const view = new DataView(padded.buffer);
  const state = new Array(25).fill(0n);

  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let i = 0; i < rate / 8; i++) state[i] ^= view.getBigUint64(offset + i * 8, true);
    for (const roundConstant of ROUND_CONSTANTS) {
      const c = [0, 1, 2, 3, 4].map((x) => state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20]);
      for (let x = 0; x < 5; x++) {
        const d = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1);
        for (let y = 0; y < 25; y += 5) state[x + y] ^= d;
      }
      const b = new Array(25);
      for (let x = 0; x < 5; x++) {
        for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(state[x + 5 * y], ROTATIONS[x + 5 * y]);
      }
      for (let x = 0; x < 5; x++) {
        for (let y = 0; y < 25; y += 5) state[x + y] = b[x + y] ^ (~b[((x + 1) % 5) + y] & MASK64 & b[((x + 2) % 5) + y]);
      }
      state[0] ^= roundConstant;
    }
  }

  const digest = new Uint8Array(32);
  const out = new DataView(digest.buffer);
  for (let i = 0; i < 4; i++) out.setBigUint64(i * 8, state[i], true);
  return digest;
}

// ------------------------------------------------------------------ encoding

const utf8 = new TextEncoder();

export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export function fromHex(hex) {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length % 2 || /[^0-9a-f]/i.test(clean)) throw new Error('malformed hex data');
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
  return bytes;
}

/** ENS namehash (EIP-137). The name must already be normalised (lower-case ASCII here). */
export function namehash(name) {
  let node = new Uint8Array(32);
  if (!name) return node;
  for (const label of name.split('.').reverse()) {
    const pair = new Uint8Array(64);
    pair.set(node);
    pair.set(keccak256(utf8.encode(label)), 32);
    node = keccak256(pair);
  }
  return node;
}

/** DNS wire format of a name: length-prefixed labels ending in a zero byte. */
export function dnsEncode(name) {
  const out = [];
  for (const label of name.split('.')) {
    const bytes = utf8.encode(label);
    if (bytes.length === 0 || bytes.length > 255) throw new Error(`invalid ENS label in "${name}"`);
    out.push(bytes.length, ...bytes);
  }
  out.push(0);
  return Uint8Array.from(out);
}

const word = (n) => n.toString(16).padStart(64, '0');
const abiBytes = (hex) => word(hex.length / 2) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');

/** Call data for UniversalResolver.resolve(dnsEncode(name), contenthash(namehash(name))). */
export function encodeResolveCall(name) {
  const dnsName = abiBytes(toHex(dnsEncode(name)));
  const innerCall = abiBytes(SELECTOR_CONTENTHASH + toHex(namehash(name)));
  return '0x' + SELECTOR_RESOLVE + word(64) + word(64 + dnsName.length / 2) + dnsName + innerCall;
}

function readWord(bytes, offset) {
  if (offset + 32 > bytes.length) throw new Error('truncated resolver response');
  const value = BigInt('0x' + toHex(bytes.subarray(offset, offset + 32)));
  if (value > BigInt(bytes.length)) throw new Error('malformed resolver response');
  return Number(value);
}

function readBytes(bytes, offset) {
  const length = readWord(bytes, offset);
  if (offset + 32 + length > bytes.length) throw new Error('truncated resolver response');
  return bytes.subarray(offset + 32, offset + 32 + length);
}

/** Unwraps resolve()'s `(bytes result, address resolver)` and the `(bytes)` inside result. */
export function decodeResolveResult(hex) {
  const outer = fromHex(hex);
  const result = readBytes(outer, readWord(outer, 0));
  if (result.length === 0) return result;
  return readBytes(result, readWord(result, 0));
}

const OTHER_NETWORKS = [
  ['e301', 'IPFS'],
  ['e501', 'IPNS'],
  ['90b2ca05', 'Arweave'],
];

/**
 * Decodes an EIP-1577 content hash.
 * @returns {{protocol: 'swarm', hash: string} | {protocol: string} | null} null when empty
 */
export function decodeContenthash(bytes) {
  if (bytes.length === 0) return null;
  const hex = toHex(bytes);
  // swarm-ns, CIDv1, swarm-manifest, keccak-256, 32 bytes
  if (hex.startsWith('e40101fa011b20') && bytes.length === 39) return { protocol: 'swarm', hash: hex.slice(14) };
  const known = OTHER_NETWORKS.find(([prefix]) => hex.startsWith(prefix));
  return { protocol: known ? known[1] : 'another network' };
}

// -------------------------------------------------------------------- lookup

/** Asks one RPC endpoint. Rejects when the endpoint gives no usable answer. */
async function askEndpoint(url, body, fetchImpl, timeoutMs) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const reply = await response.json();

  if (reply.error) {
    const data = typeof reply.error.data === 'string' ? reply.error.data.toLowerCase() : '';
    const reverted = /^0x[0-9a-f]{8}/.test(data) || /revert/i.test(reply.error.message ?? '');
    if (!reverted) throw new Error(reply.error.message ?? 'RPC error');
    if (data.startsWith(ERROR_OFFCHAIN_LOOKUP)) return { protocol: null, reason: 'offchain' };
    if (data.startsWith(ERROR_RESOLVER_NOT_FOUND)) return { protocol: null, reason: 'not-found' };
    return { protocol: null, reason: 'no-record' };
  }
  if (typeof reply.result !== 'string') throw new Error('unexpected RPC reply');
  return decodeContenthash(decodeResolveResult(reply.result)) ?? { protocol: null, reason: 'no-record' };
}

/**
 * Looks up the content record of an ENS name.
 *
 * Resolves to one of
 *   { protocol: 'swarm', hash }      the name points at a Swarm reference
 *   { protocol: 'IPFS' | ... }       the name points somewhere Bee cannot serve
 *   { protocol: null, reason }       'not-found' | 'no-record' | 'offchain'
 *
 * All endpoints are asked at once and the answer is accepted as soon as two of
 * them agree, so one faulty or dishonest provider cannot point a name at other
 * content. If only a single endpoint answers at all, its answer is used. Rejects
 * when none answers, or when the answers contradict each other.
 *
 * @param {string} name normalised ENS name
 * @param {string[]} rpcUrls Ethereum mainnet JSON-RPC endpoints
 */
export function lookupContenthash(name, rpcUrls, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  if (rpcUrls.length === 0) return Promise.reject(new Error('no Ethereum RPC endpoint is configured'));
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'eth_call',
    params: [{ to: UNIVERSAL_RESOLVER, data: encodeResolveCall(name) }, 'latest'],
  });
  const needed = Math.min(2, rpcUrls.length);

  return new Promise((resolve, reject) => {
    const votes = new Map(); // serialised answer -> number of endpoints that gave it
    const failures = [];
    let pending = rpcUrls.length;
    let settled = false;

    const finish = () => {
      if (settled || --pending > 0) return;
      settled = true;
      if (votes.size === 1) resolve(JSON.parse(votes.keys().next().value));
      else if (votes.size === 0) reject(new Error(`no Ethereum RPC endpoint answered (${failures.join('; ')})`));
      else reject(new Error('the Ethereum RPC endpoints gave different answers for this name'));
    };

    for (const url of rpcUrls) {
      askEndpoint(url, body, fetchImpl, timeoutMs).then(
        (answer) => {
          const key = JSON.stringify(answer);
          votes.set(key, (votes.get(key) ?? 0) + 1);
          if (!settled && votes.get(key) >= needed) {
            settled = true;
            resolve(answer);
          }
          finish();
        },
        (error) => {
          failures.push(`${hostOf(url)}: ${error.message}`);
          finish();
        },
      );
    }
  });
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
