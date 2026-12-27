#!/usr/bin/env node
/**
 * Fails CI when the demo's Stellar deployment table disagrees with the pinned
 * canonical manifest source.
 *
 * The canonical source of truth is wraith-protocol/contracts
 * deployments/manifest.json. This repo pins a reviewed snapshot
 * (src/lib/stellar/canonical-manifest.pinned.json) so CI is deterministic and
 * offline. Updating the pinned snapshot is an explicit, reviewed action.
 *
 * Checks:
 *  - pinned snapshot has required source metadata (repo/ref/path/commit/sha)
 *    and the SHA-256 covers the exact pinned manifest content
 *  - the demo table contains only IDs present in the pinned canonical manifest
 *    for the same network; independently authored IDs fail closed
 *  - canonical Stellar records must be accounted for in the demo table
 *  - every deployed contract ID is a valid Stellar contract address
 *  - unsupported canonical Stellar networks fail closed
 *
 * Optional flags:
 *  - `--verify-remote`: fetch source.canonicalUrl and require the exact bytes to
 *    match source.manifestSha and source.manifest, so the pin is verified against
 *    the real canonical file rather than only internal JSON consistency.
 *  - `--require-merged`: additionally require source.commit to be reachable from
 *    the canonical repo's default branch (use once the canonical records land).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const PINNED_PATH = path.join(ROOT, 'src/lib/stellar/canonical-manifest.pinned.json');
const DEMO_MANIFEST_PATH = path.join(ROOT, 'src/lib/stellar/deployment-manifest.ts');

function fail(message) {
  console.error(`deployment-manifest: ${message}`);
  process.exitCode = 1;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const CONTRACT_VERSION_BYTE = 16;
const CONTRACT_ADDRESS_BYTES = 1 + 32 + 2;

function decodeBase32(text) {
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (const char of text) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) return null;
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >>> bits) & 0xff);
    }
  }
  return Uint8Array.from(bytes);
}

function crc16XModem(payload) {
  let crc = 0x0000;
  for (const byte of payload) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function isStellarContractId(value) {
  if (typeof value !== 'string' || value.length !== 56) return false;
  const bytes = decodeBase32(value);
  if (!bytes || bytes.length !== CONTRACT_ADDRESS_BYTES) return false;
  if (bytes[0] !== CONTRACT_VERSION_BYTE) return false;
  const checksum = crc16XModem(bytes.subarray(0, 1 + 32));
  return bytes[33] === (checksum & 0xff) && bytes[34] === ((checksum >>> 8) & 0xff);
}

function parseDemoManifest(source) {
  // Keep this parser narrow and deterministic: the manifest file is a static
  // literal table. We intentionally avoid executing TS.
  const marker = 'export const STELLAR_DEPLOYMENT_MANIFEST';
  const start = source.indexOf(marker);
  if (start < 0) {
    throw new Error('deployment-manifest.ts does not export STELLAR_DEPLOYMENT_MANIFEST.');
  }
  const declaration = source
    .slice(start)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  const equals = declaration.indexOf('=');
  const open = equals < 0 ? -1 : declaration.indexOf('{', equals);
  let depth = 0;
  let end = -1;
  for (let index = open; open >= 0 && index < declaration.length; index += 1) {
    if (declaration[index] === '{') depth += 1;
    if (declaration[index] === '}' && --depth === 0) {
      end = index;
      break;
    }
  }
  if (open < 0 || end < 0) {
    throw new Error('Could not read the STELLAR_DEPLOYMENT_MANIFEST object literal.');
  }
  const table = declaration.slice(open, end + 1);

  const networks = ['testnet', 'futurenet', 'public'];
  const out = {};
  for (const network of networks) {
    // Match both inline (`testnet: { announcer: '...' }`) and multiline blocks,
    // so a formatted one-line entry cannot bypass the fail-closed check.
    const block = table.match(new RegExp(`\\b${network}\\s*:\\s*\\{([^}]*)\\}`));
    out[network] = {};
    if (!block) continue;
    for (const contract of ['announcer', 'registry', 'names']) {
      const m = block[1].match(new RegExp(`${contract}\\s*:\\s*['\"]([^'\"]+)['\"]`));
      if (m) out[network][contract] = m[1];
    }
  }
  return out;
}

function normalizePinned(pinned) {
  if (!isRecord(pinned)) throw new Error('Pinned manifest must be a JSON object.');
  const source = pinned.source;
  if (!isRecord(source)) throw new Error('Pinned manifest is missing source metadata.');
  for (const key of ['repo', 'ref', 'path', 'commit', 'manifestSha', 'canonicalUrl']) {
    if (!isNonEmptyString(source[key]))
      throw new Error(`Pinned manifest source.${key} is required.`);
  }
  if (!/^[0-9a-f]{64}$/.test(source.manifestSha)) {
    throw new Error('Pinned manifest source.manifestSha must be a SHA-256 hex digest.');
  }
  if (!/^[0-9a-f]{40}$/.test(source.commit)) {
    throw new Error('Pinned manifest source.commit must be a 40-character git commit SHA.');
  }
  const expectedCanonicalUrl = `https://raw.githubusercontent.com/${source.repo}/${source.commit}/${source.path}`;
  if (source.canonicalUrl !== expectedCanonicalUrl) {
    throw new Error(
      `Pinned manifest source.canonicalUrl must be the raw GitHub URL built from source.repo, source.commit, and source.path (${expectedCanonicalUrl}).`,
    );
  }
  if (source.repo !== 'wraith-protocol/contracts') {
    throw new Error(
      `Pinned manifest source.repo must be wraith-protocol/contracts (got ${source.repo}).`,
    );
  }
  if (source.path !== 'deployments/manifest.json') {
    throw new Error(
      `Pinned manifest source.path must be deployments/manifest.json (got ${source.path}).`,
    );
  }

  const manifest = pinned.manifest;
  if (!isRecord(manifest) || !Array.isArray(manifest.deployments)) {
    throw new Error('Pinned manifest must contain manifest.deployments[].');
  }
  return pinned;
}

const CANONICAL_STELLAR_CONTRACT_NAMES = {
  announcer: new Set(['wraith-stealth-announcer', 'stealth-announcer']),
  registry: new Set(['wraith-stealth-registry', 'stealth-registry']),
  names: new Set(['wraith-names', 'names']),
};

const CANONICAL_STELLAR_NETWORK_NAMES = {
  'stellar-testnet': 'testnet',
  'stellar-futurenet': 'futurenet',
  'stellar-public': 'public',
};

function canonicalStellarEntries(pinned) {
  const map = new Map();
  for (const dep of pinned.manifest.deployments) {
    if (!isRecord(dep) || dep.chain !== 'stellar') continue;
    if (!isNonEmptyString(dep.network)) {
      throw new Error('Canonical manifest has a Stellar deployment without a network name.');
    }
    const network = CANONICAL_STELLAR_NETWORK_NAMES[dep.network];
    if (!network) {
      throw new Error(
        `Canonical manifest contains unsupported Stellar network "${dep.network}". Add explicit support before accepting it.`,
      );
    }
    if (map.has(network)) {
      throw new Error(`Canonical manifest contains duplicate Stellar network "${dep.network}".`);
    }
    const ids = {};
    for (const contract of Array.isArray(dep.contracts) ? dep.contracts : []) {
      if (!isRecord(contract) || !isNonEmptyString(contract.name) || !isNonEmptyString(contract.id))
        continue;
      for (const [key, names] of Object.entries(CANONICAL_STELLAR_CONTRACT_NAMES)) {
        if (!names.has(contract.name)) continue;
        if (ids[key]) {
          throw new Error(
            `Canonical manifest has duplicate ${key} contract records for "${dep.network}".`,
          );
        }
        ids[key] = contract.id;
      }
    }
    map.set(network, ids);
  }
  return map;
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => deepEqual(item, b[index]))
    );
  }
  if (typeof a !== 'object') return false;
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  return (
    keysA.length === keysB.length &&
    keysA.every((key, index) => key === keysB[index] && deepEqual(a[key], b[key]))
  );
}

function githubHeaders(url) {
  const isApi = new URL(url).hostname === 'api.github.com';
  return {
    Accept: 'application/vnd.github+json',
    ...(isApi && process.env.GITHUB_TOKEN
      ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
      : {}),
  };
}

async function fetchText(url) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, { headers: githubHeaders(url) });
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      lastError = `HTTP ${response.status}`;
      if (response.status < 500) break;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
  throw new Error(`GET ${url} failed (${lastError})`);
}

async function verifyCanonicalRemote(pinned, requireMerged) {
  const fetchUrl =
    process.env.STELLAR_MANIFEST_CANONICAL_URL_OVERRIDE || pinned.source.canonicalUrl;
  const bytes = await fetchText(fetchUrl);
  const remoteSha = crypto.createHash('sha256').update(bytes).digest('hex');
  if (remoteSha !== pinned.source.manifestSha) {
    fail(
      `Remote canonical manifest SHA-256 mismatch (pinned ${pinned.source.manifestSha}, ` +
        `fetched ${remoteSha} from ${pinned.source.canonicalUrl}). Regenerate the pin from the ` +
        'canonical revision before updating the demo table.',
    );
    return;
  }

  const remote = JSON.parse(bytes.toString('utf8'));
  if (!deepEqual(remote, pinned.manifest)) {
    fail(
      'Remote canonical manifest content differs from the pinned snapshot even though its digest matches. ' +
        'Regenerate the pin from the canonical revision.',
    );
    return;
  }

  if (requireMerged) {
    const apiUrl = `${process.env.GITHUB_API_URL || 'https://api.github.com'}/repos/${pinned.source.repo}`;
    const repo = JSON.parse((await fetchText(apiUrl)).toString('utf8'));
    const compareUrl = `${apiUrl}/compare/${repo.default_branch}...${pinned.source.commit}`;
    const comparison = JSON.parse((await fetchText(compareUrl)).toString('utf8'));
    if (comparison.status !== 'behind' && comparison.status !== 'identical') {
      fail(
        `Pinned commit ${pinned.source.commit} is not merged into ${repo.default_branch} ` +
          `(compare status: ${comparison.status}). Wait for the canonical records to land, then ` +
          'regenerate the pin from the merged revision.',
      );
      return;
    }
  }

  console.log(
    `deployment-manifest: canonical source verified (${pinned.source.canonicalUrl}, sha256 ${remoteSha.slice(0, 12)})${requireMerged ? ', merged into default branch' : ''}`,
  );
}

async function main() {
  const pinned = normalizePinned(readJson(PINNED_PATH));
  const canonicalJson = `${JSON.stringify(pinned.manifest, null, 2)}\n`;
  const manifestSha = sha256Hex(canonicalJson);
  if (manifestSha !== pinned.source.manifestSha) {
    fail(
      `Pinned canonical manifest SHA-256 mismatch (expected ${pinned.source.manifestSha}, got ${manifestSha}). The pinned source metadata must describe the exact canonical manifest content.`,
    );
  }
  const demo = parseDemoManifest(fs.readFileSync(DEMO_MANIFEST_PATH, 'utf8'));
  const canonical = canonicalStellarEntries(pinned);

  const networks = ['testnet', 'futurenet', 'public'];
  for (const network of networks) {
    const demoIds = demo[network] || {};
    const canonicalIds = canonical.get(network) || {};
    for (const contract of ['announcer', 'registry', 'names']) {
      const demoId = demoIds[contract] || '';
      const canonicalId = canonicalIds[contract] || '';
      if (demoId !== canonicalId) {
        if (!canonicalId) {
          fail(
            `${network}.${contract} is independently authored in the demo table (demo=${demoId || '<missing>'}) with no canonical Stellar record in the pinned manifest. Remove it so callers fail closed, or pin a canonical manifest that contains this deployment.`,
          );
        } else if (!demoId) {
          fail(
            `Canonical manifest has ${network}.${contract}=${canonicalId} but the demo table omits it. Update the demo table and pinned manifest together after reviewing the canonical source.`,
          );
        } else {
          fail(
            `Canonical manifest drift detected for ${network}.${contract}: canonical=${canonicalId} demo=${demoId}. Review the contracts deployment change, then update the pinned manifest and demo table in the same PR.`,
          );
        }
      }
      if (demoId && !isStellarContractId(demoId)) {
        fail(`${network}.${contract} has an invalid Stellar contract address: ${demoId}`);
      }
      if (canonicalId && !isStellarContractId(canonicalId)) {
        fail(
          `Canonical manifest has invalid Stellar contract address for ${network}.${contract}: ${canonicalId}`,
        );
      }
    }
  }

  if (process.exitCode) process.exit(process.exitCode);
  const stellarSummary =
    canonical.size === 0
      ? 'no canonical stellar records; demo table must stay empty (fail closed)'
      : [...canonical.keys()].join(', ');
  console.log(
    `deployment-manifest: ok (pinned ${pinned.source.repo}@${pinned.source.commit.slice(0, 12)} ${pinned.source.path}, sha256 ${pinned.source.manifestSha.slice(0, 12)}; stellar: ${stellarSummary})`,
  );

  if (verifyRemote) {
    await verifyCanonicalRemote(pinned, requireMerged);
  }
}

const allowedFlags = new Set(['--verify-remote', '--require-merged']);
const flags = process.argv.slice(2);
for (const flag of flags) {
  if (!allowedFlags.has(flag)) {
    fail(`Unknown flag "${flag}". Supported flags: ${[...allowedFlags].join(', ')}.`);
    process.exit(1);
  }
}
const verifyRemote = flags.includes('--verify-remote');
const requireMerged = flags.includes('--require-merged');

try {
  await main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
