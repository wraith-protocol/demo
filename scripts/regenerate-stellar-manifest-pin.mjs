#!/usr/bin/env node
/**
 * Regenerates the pinned canonical contracts manifest snapshot from a specific
 * wraith-protocol/contracts commit and verifies the resulting pin.
 *
 * Usage:
 *   pnpm regenerate:stellar-manifest <commit-sha> [--ref <branch>] [--require-merged]
 *
 * The commit must be a canonical contracts revision that records the intended
 * Stellar deployments. Once the canonical records land on the contracts default
 * branch, regenerate from that merged revision with --require-merged (which also
 * pins source.ref to develop). The digest is computed from the exact downloaded
 * bytes so the checked-in snapshot is byte-for-byte reproducible.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PINNED_PATH = path.join(ROOT, 'src/lib/stellar/canonical-manifest.pinned.json');
const CHECKER_PATH = path.join(ROOT, 'scripts/check-stellar-deployment-manifest.mjs');

const args = process.argv.slice(2);
const positional = [];
let ref;
let requireMerged = false;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--ref') {
    ref = args[++index];
    if (!ref) {
      console.error('regenerate-stellar-manifest: --ref requires a branch name');
      process.exit(1);
    }
  } else if (arg === '--require-merged') {
    requireMerged = true;
  } else if (arg.startsWith('--')) {
    console.error(`regenerate-stellar-manifest: unknown flag ${arg}`);
    process.exit(1);
  } else {
    positional.push(arg);
  }
}

const commit = positional[0];
if (!/^[0-9a-f]{40}$/.test(commit ?? '')) {
  console.error(
    'regenerate-stellar-manifest: pass a 40-character canonical contracts commit SHA. ' +
      'Example: pnpm regenerate:stellar-manifest <commit-sha> --require-merged',
  );
  process.exit(1);
}

const previous = JSON.parse(fs.readFileSync(PINNED_PATH, 'utf8'));
const sourceRef = ref ?? (requireMerged ? 'develop' : previous.source.ref);
const canonicalUrl = `https://raw.githubusercontent.com/${previous.source.repo}/${commit}/${previous.source.path}`;

const response = await fetch(canonicalUrl);
if (!response.ok) {
  console.error(
    `regenerate-stellar-manifest: GET ${canonicalUrl} failed with HTTP ${response.status}`,
  );
  process.exit(1);
}
const bytes = Buffer.from(await response.arrayBuffer());
const manifestSha = crypto.createHash('sha256').update(bytes).digest('hex');
const manifest = JSON.parse(bytes.toString('utf8'));

const pinned = {
  source: {
    repo: previous.source.repo,
    ref: sourceRef,
    path: previous.source.path,
    commit,
    manifestSha,
    canonicalUrl,
  },
  manifest,
};
fs.writeFileSync(PINNED_PATH, `${JSON.stringify(pinned, null, 2)}\n`);

const flags = ['--verify-remote'];
if (requireMerged) flags.push('--require-merged');
const result = spawnSync(process.execPath, [CHECKER_PATH, ...flags], { stdio: 'inherit' });
if (result.status !== 0) {
  console.error('regenerate-stellar-manifest: regenerated pin failed verification');
  process.exit(result.status ?? 1);
}
console.log(`regenerate-stellar-manifest: updated ${PINNED_PATH} from ${commit}`);
