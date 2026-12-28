import { afterEach, describe, expect, it, vi } from 'vitest';
import { Networks, StrKey } from '@stellar/stellar-sdk';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pinned from './canonical-manifest.pinned.json';
import { STELLAR_DEPLOYMENT_MANIFEST } from './deployment-manifest';
import {
  STELLAR_NETWORKS,
  getStellarContractId,
  getStellarNetworkConfig,
  isStellarContractId,
  isStellarNetworkName,
  stellarNetworkForPassphrase,
} from './deployments';

const ANNOUNCER_TESTNET = 'CCJLJ2QRBJAAKIG6ELNQVXLLWMKKWVN5O2FKWUETHZGMPAD4MHK7WVWL';
const REGISTRY_TESTNET = 'CC2LAUCXYOPJ4DV4CYXNXYAXRDVOTMAWFF76W4WFD5OVQBD6TN4PYYJ5';
const NAMES_TESTNET = 'CDEMB3MAE62ZOCCKZPTYSXR5CS5WVENPOU5MDVK4PNKTZXFVDC74AFBV';

const SCRIPT_PATH = new URL(
  '../../../scripts/check-stellar-deployment-manifest.mjs',
  import.meta.url,
);
const DEMO_MANIFEST_PATH = new URL('./deployment-manifest.ts', import.meta.url);

const CANONICAL_NETWORK_NAMES: Record<string, string> = {
  'stellar-testnet': 'testnet',
  'stellar-futurenet': 'futurenet',
  'stellar-public': 'public',
};

const CANONICAL_CONTRACT_NAMES: Record<string, Set<string>> = {
  announcer: new Set(['stealth-announcer', 'wraith-stealth-announcer']),
  registry: new Set(['stealth-registry', 'wraith-stealth-registry']),
  names: new Set(['wraith-names', 'names']),
};

/** A valid address with one payload character changed: same shape, broken checksum. */
function corrupt(contractId: string): string {
  const index = 20;
  const replacement = contractId[index] === 'A' ? 'B' : 'A';
  return `${contractId.slice(0, index)}${replacement}${contractId.slice(index + 1)}`;
}

function contractIdForSeed(seed: number): string {
  return StrKey.encodeContract(
    Buffer.from(Array.from({ length: 32 }, (_, byte) => (byte + seed) & 0xff)),
  );
}

function canonicalStellarTable(manifest: unknown): Record<string, Record<string, string>> {
  const table: Record<string, Record<string, string>> = {
    testnet: {},
    futurenet: {},
    public: {},
  };
  const deployments = (manifest as { deployments?: Array<Record<string, unknown>> }).deployments;
  for (const dep of deployments ?? []) {
    if (dep.chain !== 'stellar') continue;
    const network = CANONICAL_NETWORK_NAMES[String(dep.network)];
    if (!network) continue;
    for (const contract of (dep.contracts as Array<Record<string, unknown>>) ?? []) {
      for (const [key, names] of Object.entries(CANONICAL_CONTRACT_NAMES)) {
        if (names.has(String(contract.name))) table[network][key] = String(contract.id);
      }
    }
  }
  return table;
}

function withManifestSha(mutated: any) {
  mutated.source.manifestSha = createHash('sha256')
    .update(`${JSON.stringify(mutated.manifest, null, 2)}\n`)
    .digest('hex');
  return mutated;
}

function withStellarRecord(
  base: typeof pinned,
  contracts: Array<{ name: string; id: string }>,
): typeof pinned {
  const mutated = structuredClone(base) as any;
  mutated.manifest.deployments = mutated.manifest.deployments.filter(
    (dep: any) => !(dep.chain === 'stellar' && dep.network === 'stellar-testnet'),
  );
  mutated.manifest.deployments.push({
    chain: 'stellar',
    network: 'stellar-testnet',
    networkId: 'Test SDF Network ; September 2015',
    rpcUrl: 'https://soroban-testnet.stellar.org',
    recordedBy: 'test',
    contracts,
  });
  return withManifestSha(mutated);
}

function demoManifestSource(table: Record<string, Record<string, string>> = {}): string {
  const render = (contracts: Record<string, string> | undefined) => {
    const entries = Object.entries(contracts ?? {});
    if (entries.length === 0) return '{}';
    return `{\n${entries.map(([contract, id]) => `    ${contract}: '${id}',`).join('\n')}\n  }`;
  };
  return [
    'export const STELLAR_DEPLOYMENT_MANIFEST = {',
    `  testnet: ${render(table.testnet)},`,
    `  futurenet: ${render(table.futurenet)},`,
    `  public: ${render(table.public)},`,
    '};',
    '',
  ].join('\n');
}

const execFileAsync = promisify(execFile);

function createManifestCheckDir(pinnedJson: unknown, demoManifestSourceText?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'stellar-manifest-'));
  mkdirSync(join(dir, 'src/lib/stellar'), { recursive: true });
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(
    join(dir, 'src/lib/stellar/canonical-manifest.pinned.json'),
    `${JSON.stringify(pinnedJson, null, 2)}\n`,
  );
  writeFileSync(
    join(dir, 'src/lib/stellar/deployment-manifest.ts'),
    demoManifestSourceText ?? readFileSync(DEMO_MANIFEST_PATH, 'utf8'),
  );
  writeFileSync(
    join(dir, 'scripts/check-stellar-deployment-manifest.mjs'),
    readFileSync(SCRIPT_PATH, 'utf8'),
  );
  return dir;
}

function runManifestCheck(pinnedJson: unknown, demoManifestSourceText?: string) {
  const dir = createManifestCheckDir(pinnedJson, demoManifestSourceText);
  try {
    execFileSync('node', ['scripts/check-stellar-deployment-manifest.mjs'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, output: '' };
  } catch (e: any) {
    return { ok: false, output: String(e.stderr || e.stdout || e.message) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runManifestCheckAsync(
  pinnedJson: unknown,
  args: string[],
  env: Record<string, string> = {},
) {
  const dir = createManifestCheckDir(pinnedJson);
  try {
    const { stdout, stderr } = await execFileAsync(
      'node',
      ['scripts/check-stellar-deployment-manifest.mjs', ...args],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, ...env },
      },
    );
    return { ok: true, output: `${stdout}${stderr}` };
  } catch (e: any) {
    return { ok: false, output: String(e.stderr || e.stdout || e.message) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withCanonicalServer(
  routes: Record<string, string>,
  fn: (baseUrl: string) => Promise<void>,
) {
  const server = createServer((req, res) => {
    const body = routes[req.url ?? ''];
    if (body === undefined) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Could not determine local canonical server port');
  }
  try {
    await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Stellar deployment manifest', () => {
  it('matches the pinned canonical Stellar deployment records', () => {
    expect(STELLAR_DEPLOYMENT_MANIFEST).toEqual(canonicalStellarTable(pinned.manifest));
  });

  it('records canonical source metadata for the pinned revision', async () => {
    expect(pinned.source.repo).toBe('wraith-protocol/contracts');
    expect(pinned.source.path).toBe('deployments/manifest.json');
    expect(pinned.source.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(pinned.source.manifestSha).toMatch(/^[0-9a-f]{64}$/);
    expect(pinned.source.canonicalUrl).toContain(pinned.source.commit);
    const canonicalJson = `${JSON.stringify(pinned.manifest, null, 2)}\n`;
    const expectedSha = Array.from(
      new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson)),
      ),
    )
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(pinned.source.manifestSha).toBe(expectedSha);
  });

  it('pins the canonical stellar-testnet records that back the default table', () => {
    const canonical = canonicalStellarTable(pinned.manifest);
    expect(canonical.testnet.announcer).toBe(ANNOUNCER_TESTNET);
    expect(canonical.testnet.names).toBe(NAMES_TESTNET);
    expect(canonical.testnet.registry).toBeUndefined();
  });

  it('resolves the default testnet contracts from the pinned canonical record', () => {
    expect(getStellarContractId('announcer', 'testnet')).toBe(ANNOUNCER_TESTNET);
    expect(getStellarContractId('names', 'testnet')).toBe(NAMES_TESTNET);
  });

  it('matches registry availability to the pinned canonical record', () => {
    const canonical = canonicalStellarTable(pinned.manifest);
    if (canonical.testnet.registry) {
      expect(getStellarContractId('registry', 'testnet')).toBe(canonical.testnet.registry);
    } else {
      // Pinned canonical record marks registry undeployed: fail closed.
      // If a future pinned record deploys registry, the missing-contract case
      // remains covered by the explicit incomplete-fixture tests below.
      expect(() => getStellarContractId('registry', 'testnet')).toThrow(/not deployed/);
    }
  });

  it('only lists contract addresses the SDK accepts', () => {
    for (const [network, contracts] of Object.entries(STELLAR_DEPLOYMENT_MANIFEST)) {
      for (const [contract, contractId] of Object.entries(contracts)) {
        expect(StrKey.isValidContract(contractId as string), `${network}.${contract}`).toBe(true);
      }
    }
  });

  it('binds each contract to at most one network', () => {
    const seen = new Map<string, string>();
    for (const [network, contracts] of Object.entries(STELLAR_DEPLOYMENT_MANIFEST)) {
      for (const [contract, contractId] of Object.entries(contracts)) {
        const previous = seen.get(contractId as string);
        expect(previous, `${contract} on ${network} duplicates ${previous}`).toBeUndefined();
        seen.set(contractId as string, `${network}.${contract}`);
      }
    }
  });

  it('passes the manifest check for the current pinned canonical source', () => {
    const result = runManifestCheck(pinned);
    expect(result.ok, result.output).toBe(true);
  });

  it('verifies the pinned SHA-256 against the exact remote canonical bytes', async () => {
    const canonicalJson = `${JSON.stringify(pinned.manifest, null, 2)}\n`;
    await withCanonicalServer({ '/manifest.json': canonicalJson }, async (baseUrl) => {
      const result = await runManifestCheckAsync(pinned, ['--verify-remote'], {
        STELLAR_MANIFEST_CANONICAL_URL_OVERRIDE: `${baseUrl}/manifest.json`,
      });
      expect(result.ok, result.output).toBe(true);
      expect(result.output).toContain('canonical source verified');
    });
  });

  it('rejects a canonicalUrl that is not built from the pinned repo/commit/path', () => {
    const mutated = structuredClone(pinned) as any;
    mutated.source.canonicalUrl = `https://evil.example/${pinned.source.commit}/manifest.json`;
    const result = runManifestCheck(mutated);
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(
      /canonicalUrl must be the raw GitHub URL built from source\.repo, source\.commit, and source\.path/,
    );
  });

  it('fails remote verification when the canonical file bytes drift from the pin', async () => {
    const mutatedManifest = structuredClone(pinned.manifest) as any;
    mutatedManifest.deployments.find(
      (dep: any) => dep.chain === 'stellar',
    ).contracts[0].provenance.reason = 'Changed canonical provenance';
    const remoteJson = `${JSON.stringify(mutatedManifest, null, 2)}\n`;
    await withCanonicalServer({ '/manifest.json': remoteJson }, async (baseUrl) => {
      const result = await runManifestCheckAsync(pinned, ['--verify-remote'], {
        STELLAR_MANIFEST_CANONICAL_URL_OVERRIDE: `${baseUrl}/manifest.json`,
      });
      expect(result.ok).toBe(false);
      expect(result.output).toMatch(/Remote canonical manifest SHA-256 mismatch/);
    });
  });

  it('rejects an unmerged canonical revision when --require-merged is set', async () => {
    const canonicalJson = `${JSON.stringify(pinned.manifest, null, 2)}\n`;
    const canonicalPath = '/manifest.json';
    const repoPath = `/repos/${pinned.source.repo}`;
    const comparePath = `${repoPath}/compare/develop...${pinned.source.commit}`;
    await withCanonicalServer(
      {
        [canonicalPath]: canonicalJson,
        [repoPath]: JSON.stringify({ default_branch: 'develop' }),
        [comparePath]: JSON.stringify({ status: 'ahead' }),
      },
      async (baseUrl) => {
        const result = await runManifestCheckAsync(
          pinned,
          ['--verify-remote', '--require-merged'],
          {
            GITHUB_API_URL: baseUrl,
            STELLAR_MANIFEST_CANONICAL_URL_OVERRIDE: `${baseUrl}${canonicalPath}`,
          },
        );
        expect(result.ok).toBe(false);
        expect(result.output).toMatch(/not merged into develop/);
      },
    );
  });

  it('accepts a merged canonical revision when --require-merged is set', async () => {
    const canonicalJson = `${JSON.stringify(pinned.manifest, null, 2)}\n`;
    const canonicalPath = '/manifest.json';
    const repoPath = `/repos/${pinned.source.repo}`;
    const comparePath = `${repoPath}/compare/develop...${pinned.source.commit}`;
    await withCanonicalServer(
      {
        [canonicalPath]: canonicalJson,
        [repoPath]: JSON.stringify({ default_branch: 'develop' }),
        [comparePath]: JSON.stringify({ status: 'behind' }),
      },
      async (baseUrl) => {
        const result = await runManifestCheckAsync(
          pinned,
          ['--verify-remote', '--require-merged'],
          {
            GITHUB_API_URL: baseUrl,
            STELLAR_MANIFEST_CANONICAL_URL_OVERRIDE: `${baseUrl}${canonicalPath}`,
          },
        );
        expect(result.ok, result.output).toBe(true);
        expect(result.output).toContain('merged into default branch');
      },
    );
  });

  it('rejects an independently authored Stellar ID when canonical has no record', () => {
    const demo = demoManifestSource({ testnet: { registry: REGISTRY_TESTNET } });
    const result = runManifestCheck(pinned, demo);
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/independently authored|no canonical Stellar record/);
    expect(result.output).toContain('testnet.registry');
  });

  it('rejects an inline independently authored Stellar ID when canonical has no record', () => {
    const demo = [
      'export const STELLAR_DEPLOYMENT_MANIFEST = {',
      `  testnet: { announcer: '${ANNOUNCER_TESTNET}', registry: '${REGISTRY_TESTNET}' },`,
      '  futurenet: {},',
      '  public: {},',
      '};',
      '',
    ].join('\n');
    const result = runManifestCheck(pinned, demo);
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/independently authored|no canonical Stellar record/);
    expect(result.output).toContain('testnet.registry');
  });

  it('ignores decoy tables and comments outside the exported manifest', () => {
    const demo = [
      `const decoy = { testnet: { registry: '${REGISTRY_TESTNET}' } };`,
      `// testnet: { registry: '${REGISTRY_TESTNET}' }`,
      'export const STELLAR_DEPLOYMENT_MANIFEST = {',
      '  testnet: {',
      `    // announcer: '${REGISTRY_TESTNET}'`,
      `    announcer: '${ANNOUNCER_TESTNET}',`,
      `    names: '${NAMES_TESTNET}',`,
      '  },',
      '  futurenet: {},',
      '  public: {},',
      '};',
      '',
    ].join('\n');
    const result = runManifestCheck(pinned, demo);
    expect(result.ok, result.output).toBe(true);
  });

  it('fails when a canonical Stellar ID changes for each supported contract', () => {
    const originalId = contractIdForSeed(7);
    const changedId = contractIdForSeed(9);
    const cases = [
      { canonicalName: 'stealth-announcer', contract: 'announcer' },
      { canonicalName: 'wraith-stealth-announcer', contract: 'announcer' },
      { canonicalName: 'stealth-registry', contract: 'registry' },
      { canonicalName: 'wraith-stealth-registry', contract: 'registry' },
      { canonicalName: 'wraith-names', contract: 'names' },
      { canonicalName: 'names', contract: 'names' },
    ] as const;

    for (const c of cases) {
      const baseline = withStellarRecord(pinned, [{ name: c.canonicalName, id: originalId }]);
      const demo = demoManifestSource({ testnet: { [c.contract]: originalId } });
      const baselineResult = runManifestCheck(baseline, demo);
      expect(baselineResult.ok, `${c.canonicalName}: ${baselineResult.output}`).toBe(true);

      const changed = withStellarRecord(pinned, [{ name: c.canonicalName, id: changedId }]);
      const changedResult = runManifestCheck(changed, demo);
      expect(changedResult.ok).toBe(false);
      expect(changedResult.output).toMatch(/Canonical manifest drift detected/);
      expect(changedResult.output).toContain(`testnet.${c.contract}`);
    }
  });

  it('rejects a missing demo entry when the canonical manifest adds a Stellar ID', () => {
    const canonical = withStellarRecord(pinned, [
      { name: 'stealth-announcer', id: ANNOUNCER_TESTNET },
    ]);
    const result = runManifestCheck(canonical, demoManifestSource());
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/demo table omits/);
    expect(result.output).toContain('testnet.announcer');
  });

  it('rejects a pinned manifest whose SHA-256 does not match its content', () => {
    const mutated = structuredClone(pinned) as any;
    mutated.source.manifestSha = '0'.repeat(64);
    const result = runManifestCheck(mutated);
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/SHA-256 mismatch/);
  });

  it('rejects a canonical manifest with an unsupported Stellar network', () => {
    const mutated = structuredClone(pinned) as any;
    mutated.manifest.deployments.push({
      chain: 'stellar',
      network: 'stellar-customnet',
      networkId: 'Custom',
      rpcUrl: 'https://example.invalid',
      recordedBy: 'test',
      contracts: [{ name: 'stealth-announcer', id: ANNOUNCER_TESTNET }],
    });
    withManifestSha(mutated);
    const result = runManifestCheck(mutated);
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/unsupported Stellar network/);
  });
});

describe('isStellarContractId', () => {
  it('agrees with the SDK on deployed addresses', () => {
    for (const contractId of [ANNOUNCER_TESTNET, REGISTRY_TESTNET]) {
      expect(isStellarContractId(contractId)).toBe(true);
      expect(StrKey.isValidContract(contractId)).toBe(true);
    }
  });

  it('agrees with the SDK on freshly encoded addresses', () => {
    for (let i = 0; i < 8; i += 1) {
      const key = Buffer.alloc(32);
      for (let byte = 0; byte < 32; byte += 1) key[byte] = byte + i;
      const contractId = StrKey.encodeContract(key);
      expect(isStellarContractId(contractId), contractId).toBe(true);
    }
  });

  it('rejects a corrupted checksum, a wrong version byte, and non-addresses', () => {
    expect(isStellarContractId(corrupt(ANNOUNCER_TESTNET))).toBe(false);
    expect(StrKey.isValidContract(corrupt(ANNOUNCER_TESTNET))).toBe(false);

    // Same length and alphabet, but an account (G...) rather than a contract.
    const accountId = 'GAK6Z5UVGUVSEK6PEOCAYJIMT7EGF4LI6G35XZJH5V3K2T6OZZWZST5D';
    expect(isStellarContractId(accountId)).toBe(false);

    expect(isStellarContractId('')).toBe(false);
    expect(isStellarContractId(ANNOUNCER_TESTNET.slice(0, 55))).toBe(false);
    expect(isStellarContractId('not-a-contract-id')).toBe(false);
    expect(isStellarContractId(undefined)).toBe(false);
  });
});

describe('network selection', () => {
  it('uses passphrases the SDK publishes', () => {
    expect(STELLAR_NETWORKS.testnet.networkPassphrase).toBe(Networks.TESTNET);
    expect(STELLAR_NETWORKS.futurenet.networkPassphrase).toBe(Networks.FUTURENET);
    expect(STELLAR_NETWORKS.public.networkPassphrase).toBe(Networks.PUBLIC);
  });

  it('maps a wallet passphrase back to its network', () => {
    expect(stellarNetworkForPassphrase(Networks.TESTNET)?.name).toBe('testnet');
    expect(stellarNetworkForPassphrase('Public Network ; January 2010')).toBeNull();
  });

  it('defaults to testnet', () => {
    expect(getStellarNetworkConfig().name).toBe('testnet');
    expect(isStellarNetworkName('testnet')).toBe(true);
    expect(isStellarNetworkName('mainnet')).toBe(false);
  });

  it('fails closed on an unsupported selected network instead of guessing', () => {
    vi.stubEnv('VITE_STELLAR_NETWORK', 'stagingnet');
    expect(() => getStellarNetworkConfig()).toThrow(/not supported/);
    expect(() => getStellarContractId('announcer')).toThrow(/not supported/);
  });
});

describe('getStellarContractId fail-closed paths', () => {
  it('refuses a contract with no deployment on the selected network', () => {
    expect(() => getStellarContractId('announcer', 'public')).toThrow(/not deployed/);
    expect(() => getStellarContractId('names', 'futurenet')).toThrow(/not deployed/);
  });

  it('refuses an unsupported network rather than falling back to testnet', () => {
    expect(() => getStellarContractId('announcer', 'mainnet' as 'public')).toThrow(
      /No Stellar deployment configuration/,
    );
  });

  it('rejects an override that is not a contract address', () => {
    vi.stubEnv('VITE_STELLAR_ANNOUNCER_CONTRACT_ID', corrupt(REGISTRY_TESTNET));
    expect(() => getStellarContractId('announcer', 'testnet')).toThrow(
      /is not a valid Stellar contract address/,
    );
  });

  it('takes an override for a redeploy without touching the manifest', () => {
    const redeployed = contractIdForSeed(40);
    vi.stubEnv('VITE_STELLAR_REGISTRY_CONTRACT_ID', redeployed);
    expect(getStellarContractId('registry', 'testnet')).toBe(redeployed);
  });

  it('ignores a blank override so a mis-set env var cannot disable the record', () => {
    vi.stubEnv('VITE_STELLAR_ANNOUNCER_CONTRACT_ID', '   ');
    expect(getStellarContractId('announcer', 'testnet')).toBe(ANNOUNCER_TESTNET);
  });

  it('uses the same resolved deployment record across main-thread and worker consumers', async () => {
    const expectedAnnouncer = getStellarContractId('announcer', 'testnet');
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ events: [], latestLedger: 100 }),
    });
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('self', {
      postMessage: vi.fn(),
      onmessage: null,
      addEventListener: vi.fn(),
    });

    vi.resetModules();
    await import('../../workers/stellar-scanner.worker');
    await (self as any).onmessage({
      data: {
        rpcUrl: STELLAR_NETWORKS.testnet.rpcUrl,
        announcerContract: expectedAnnouncer,
        viewingKey: new Uint8Array(32),
        spendingPubKey: new Uint8Array(32),
        spendingScalar: 1n,
        startLedger: 1,
        pageLimit: 1,
      },
    });

    // Main thread and worker both receive the same resolved contract ID.
    expect(expectedAnnouncer).toBe(ANNOUNCER_TESTNET);
    expect(fetchSpy).toHaveBeenCalled();
    const fetchBody = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    expect(JSON.stringify(fetchBody)).toContain(expectedAnnouncer);
  });

  it('service worker and worker entrypoints consume the shared deployment manifest module', async () => {
    const fs = await import('node:fs/promises');
    const swSource = await fs.readFile(new URL('../../sw/app-sw.ts', import.meta.url), 'utf8');
    const workerSource = await fs.readFile(
      new URL('../../workers/stellar-scanner.worker.ts', import.meta.url),
      'utf8',
    );

    expect(swSource).toContain("getStellarContractId('announcer')");
    expect(swSource).toContain("from '../lib/stellar/deployments'");
    expect(swSource).not.toMatch(/CCJLJ2QRBJAAKIG6ELNQVXLLWMKKWVN5O2FKWUETHZGMPAD4MHK7WVWL/);

    expect(workerSource).toContain('contractId: announcerContract');
    expect(workerSource).toContain("from '../lib/stellar/announcementRpc'");
  });
});
