import { afterEach, describe, expect, it, vi } from 'vitest';
import { Networks, StrKey } from '@stellar/stellar-sdk';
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

/** A valid address with one payload character changed: same shape, broken checksum. */
function corrupt(contractId: string): string {
  const index = 20;
  const replacement = contractId[index] === 'A' ? 'B' : 'A';
  return `${contractId.slice(0, index)}${replacement}${contractId.slice(index + 1)}`;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Stellar deployment manifest', () => {
  it('matches the pinned canonical manifest snapshot', () => {
    expect(STELLAR_DEPLOYMENT_MANIFEST).toEqual(pinned.demo.stellar);
  });

  it('records canonical source metadata for the pinned revision', async () => {
    expect(pinned.source.repo).toBe('wraith-protocol/contracts');
    expect(pinned.source.path).toBe('deployments/manifest.json');
    expect(pinned.source.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(pinned.source.manifestSha).toMatch(/^[0-9a-f]{64}$/);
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

  it('only lists contract addresses the SDK accepts', () => {
    for (const [network, contracts] of Object.entries(STELLAR_DEPLOYMENT_MANIFEST)) {
      for (const [contract, contractId] of Object.entries(contracts)) {
        expect(StrKey.isValidContract(contractId as string), `${network}.${contract}`).toBe(true);
      }
    }
  });

  it('is what the app resolves, so no call site can drift from it', () => {
    expect(getStellarContractId('announcer', 'testnet')).toBe(ANNOUNCER_TESTNET);
    expect(getStellarContractId('registry', 'testnet')).toBe(REGISTRY_TESTNET);
  });

  it('recognizes canonical Stellar contract name forms and fails on changed IDs', async () => {
    const { readFileSync, mkdtempSync, writeFileSync, rmSync, mkdirSync } = await import('node:fs');
    const { createHash } = await import('node:crypto');
    const { execFileSync } = await import('node:child_process');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');

    const scriptPath = new URL(
      '../../../scripts/check-stellar-deployment-manifest.mjs',
      import.meta.url,
    );
    const script = readFileSync(scriptPath, 'utf8');
    for (const name of [
      'stealth-announcer',
      'stealth-registry',
      'wraith-stealth-announcer',
      'wraith-stealth-registry',
    ]) {
      expect(script).toContain(`'${name}'`);
    }

    const runCheck = (mutated: unknown) => {
      const dir = mkdtempSync(join(tmpdir(), 'stellar-manifest-'));
      try {
        mkdirSync(join(dir, 'src/lib/stellar'), { recursive: true });
        mkdirSync(join(dir, 'scripts'), { recursive: true });
        writeFileSync(
          join(dir, 'src/lib/stellar/canonical-manifest.pinned.json'),
          JSON.stringify(mutated, null, 2) + '\n',
        );
        writeFileSync(
          join(dir, 'src/lib/stellar/deployment-manifest.ts'),
          readFileSync(new URL('./deployment-manifest.ts', import.meta.url), 'utf8'),
        );
        writeFileSync(join(dir, 'scripts/check-stellar-deployment-manifest.mjs'), script);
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
    };

    const cases = [
      { canonicalName: 'stealth-announcer', contract: 'announcer' },
      { canonicalName: 'stealth-registry', contract: 'registry' },
    ] as const;

    for (const c of cases) {
      const mutated = structuredClone(pinned) as any;
      mutated.manifest.deployments.push({
        chain: 'stellar',
        network: 'stellar-testnet',
        networkId: 'Test SDF Network ; September 2015',
        rpcUrl: 'https://soroban-testnet.stellar.org',
        recordedBy: 'test',
        contracts: [{ name: c.canonicalName, id: StrKey.encodeContract(Buffer.alloc(32, 7)) }],
      });
      mutated.source.manifestSha = createHash('sha256')
        .update(`${JSON.stringify(mutated.manifest, null, 2)}\n`)
        .digest('hex');

      const result = runCheck(mutated);
      expect(result.ok).toBe(false);
      expect(result.output).toMatch(/Canonical manifest drift detected/);
      expect(result.output).toContain(`testnet.${c.contract}`);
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
    expect(() => getStellarContractId('names', 'testnet')).toThrow(/not deployed/);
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
    const redeployed = StrKey.encodeContract(
      Buffer.from(Array.from({ length: 32 }, (_, byte) => byte + 40)),
    );
    vi.stubEnv('VITE_STELLAR_REGISTRY_CONTRACT_ID', redeployed);
    expect(getStellarContractId('registry', 'testnet')).toBe(redeployed);
  });

  it('ignores a blank override so a mis-set env var cannot disable the manifest', () => {
    vi.stubEnv('VITE_STELLAR_ANNOUNCER_CONTRACT_ID', '   ');
    expect(getStellarContractId('announcer', 'testnet')).toBe(ANNOUNCER_TESTNET);
  });

  it('uses the same generated manifest record across main-thread and worker consumers', async () => {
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

    // Main thread and worker both receive the same manifest-resolved ID.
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
