#!/usr/bin/env node
/**
 * Fails CI when the demo's Stellar deployment table drifts from the pinned
 * canonical manifest source.
 *
 * The canonical source of truth is wraith-protocol/contracts
 * deployments/manifest.json. This repo pins a reviewed snapshot
 * (src/lib/stellar/canonical-manifest.pinned.json) so CI is deterministic and
 * offline. Updating the pinned snapshot is an explicit, reviewed action.
 *
 * Checks:
 *  - pinned snapshot has required source metadata (repo/ref/path/commit/sha)
 *  - demo manifest IDs match the pinned Stellar deployment record
 *  - every deployed contract ID is a valid Stellar contract address
 *  - networks missing from the pinned canonical record fail closed in code
 *    (covered by unit tests) and cannot be "added" implicitly here
 *  - when canonical manifest includes a Stellar deployment entry, its IDs must
 *    match the demo/pinned record (drift fails closed)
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
  const networks = ['testnet', 'futurenet', 'public'];
  const out = {};
  for (const network of networks) {
    const block = source.match(new RegExp(`${network}:\\s*\\{([\\s\\S]*?)\\n  \\},`));
    out[network] = {};
    if (!block) continue;
    for (const contract of ['announcer', 'registry', 'names']) {
      const m = block[1].match(new RegExp(`${contract}:\\s*'([^']+)'`));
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

  const demo = pinned.demo;
  if (!isRecord(demo) || !isRecord(demo.stellar)) {
    throw new Error('Pinned manifest must contain demo.stellar mapping.');
  }
  return pinned;
}

function expectedFromPinned(pinned) {
  return pinned.demo.stellar;
}

const CANONICAL_STELLAR_CONTRACT_NAMES = {
  announcer: new Set(['wraith-stealth-announcer', 'stealth-announcer']),
  registry: new Set(['wraith-stealth-registry', 'stealth-registry']),
  names: new Set(['wraith-names', 'names']),
};

function canonicalStellarEntries(pinned) {
  const map = new Map();
  for (const dep of pinned.manifest.deployments) {
    if (!isRecord(dep) || dep.chain !== 'stellar' || !isNonEmptyString(dep.network)) continue;
    const ids = {};
    for (const contract of Array.isArray(dep.contracts) ? dep.contracts : []) {
      if (!isRecord(contract) || !isNonEmptyString(contract.name) || !isNonEmptyString(contract.id))
        continue;
      if (CANONICAL_STELLAR_CONTRACT_NAMES.announcer.has(contract.name))
        ids.announcer = contract.id;
      if (CANONICAL_STELLAR_CONTRACT_NAMES.registry.has(contract.name)) ids.registry = contract.id;
      if (CANONICAL_STELLAR_CONTRACT_NAMES.names.has(contract.name)) ids.names = contract.id;
    }
    map.set(dep.network, ids);
  }
  return map;
}

function sha256Hex(text) {
  // Node 18+ provides crypto.webcrypto-less createHash via node:crypto.
  return crypto.createHash('sha256').update(text).digest('hex');
}

function main() {
  const pinned = normalizePinned(readJson(PINNED_PATH));
  const canonicalJson = `${JSON.stringify(pinned.manifest, null, 2)}\n`;
  const manifestSha = sha256Hex(canonicalJson);
  if (manifestSha !== pinned.source.manifestSha) {
    fail(
      `Pinned canonical manifest SHA-256 mismatch (expected ${pinned.source.manifestSha}, got ${manifestSha}). The pinned source metadata must describe the exact canonical manifest content.`,
    );
  }
  const demo = parseDemoManifest(fs.readFileSync(DEMO_MANIFEST_PATH, 'utf8'));
  const expected = expectedFromPinned(pinned);
  const canonical = canonicalStellarEntries(pinned);

  const networks = ['testnet', 'futurenet', 'public'];
  for (const network of networks) {
    const demoIds = demo[network] || {};
    const expectedIds = expected[network] || {};
    for (const contract of ['announcer', 'registry', 'names']) {
      const demoId = demoIds[contract];
      const expectedId = expectedIds[contract];
      if ((demoId || '') !== (expectedId || '')) {
        fail(
          `${network}.${contract} does not match pinned demo manifest (demo=${demoId || '<missing>'}, pinned=${expectedId || '<missing>'}). Update the pinned manifest and demo table together after reviewing the canonical source.`,
        );
      }
      if (demoId && !isStellarContractId(demoId)) {
        fail(`${network}.${contract} has an invalid Stellar contract address: ${demoId}`);
      }
    }
  }

  // If the canonical manifest starts publishing Stellar deployments, they must
  // match the pinned/demo record exactly. This is the drift check requested by
  // the issue: a changed canonical contract ID fails CI until reviewed.
  const networkNameMap = {
    'stellar-testnet': 'testnet',
    'stellar-futurenet': 'futurenet',
    'stellar-public': 'public',
  };
  for (const [canonicalNetwork, ids] of canonical.entries()) {
    const localNetwork = networkNameMap[canonicalNetwork];
    if (!localNetwork) {
      fail(
        `Canonical manifest contains unsupported Stellar network "${canonicalNetwork}". Add explicit support before accepting it.`,
      );
      continue;
    }
    for (const contract of ['announcer', 'registry', 'names']) {
      const canonicalId = ids[contract] || '';
      const pinnedId = (expected[localNetwork] || {})[contract] || '';
      if (canonicalId !== pinnedId) {
        fail(
          `Canonical manifest drift detected for ${localNetwork}.${contract}: canonical=${canonicalId || '<missing>'} pinned=${pinnedId || '<missing>'}. Review the contracts deployment change, then update the pinned manifest and demo table in the same PR.`,
        );
      }
      if (canonicalId && !isStellarContractId(canonicalId)) {
        fail(
          `Canonical manifest has invalid Stellar contract address for ${localNetwork}.${contract}: ${canonicalId}`,
        );
      }
    }
  }

  if (process.exitCode) process.exit(process.exitCode);
  console.log(
    `deployment-manifest: ok (pinned ${pinned.source.repo}@${pinned.source.commit.slice(0, 12)} ${pinned.source.path}, sha256 ${pinned.source.manifestSha.slice(0, 12)})`,
  );
}

main();
