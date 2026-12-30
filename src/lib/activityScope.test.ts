import { describe, expect, it } from 'vitest';
import type { ActivityEntry } from '@/stores/activityStore';
import { filterActivityByScopes, type ActivityWalletScope } from '@/lib/activityScope';

function entry(
  overrides: Partial<ActivityEntry> & Pick<ActivityEntry, 'id' | 'chain' | 'wallet'>,
) {
  return {
    kind: 'stealth-send',
    direction: 'out',
    status: 'confirmed',
    timestamp: 1,
    ...overrides,
  } satisfies ActivityEntry;
}

describe('filterActivityByScopes', () => {
  const histories = [
    entry({ id: 'evm-alice', chain: 'horizen', wallet: '0xalice', network: '2651420' }),
    entry({ id: 'stellar-alice', chain: 'stellar', wallet: 'GALICE' }),
    entry({ id: 'solana-bob', chain: 'solana', wallet: 'BobSol', network: 'devnet' }),
    entry({ id: 'ckb-alice-other-network', chain: 'ckb', wallet: 'CKB_ALICE', network: 'mainnet' }),
  ];

  it('combines matching accounts across chains and excludes another account', () => {
    const scopes: ActivityWalletScope[] = [
      { chain: 'horizen', wallet: '0xalice', network: '2651420' },
      {
        chain: 'stellar',
        wallet: 'GALICE',
        network: 'Test SDF Network ; September 2015',
      },
    ];

    expect(filterActivityByScopes(histories, scopes).map(({ id }) => id).sort()).toEqual([
      'evm-alice',
      'stellar-alice',
    ]);
  });

  it('hides records after account or network changes and when disconnected', () => {
    expect(
      filterActivityByScopes(histories, [
        { chain: 'horizen', wallet: '0xother', network: '2651420' },
      ]),
    ).toEqual([]);
    expect(
      filterActivityByScopes(histories, [
        { chain: 'ckb', wallet: 'CKB_ALICE', network: 'testnet' },
      ]),
    ).toEqual([]);
    expect(filterActivityByScopes(histories, [])).toEqual([]);
  });

  it('uses the connected wallet scopes for each chain without a Stellar wallet', () => {
    const scopes: ActivityWalletScope[] = [
      { chain: 'horizen', wallet: '0xalice', network: '2651420' },
      { chain: 'solana', wallet: 'BobSol', network: 'devnet' },
      { chain: 'ckb', wallet: 'CKB_ALICE', network: 'mainnet' },
    ];

    expect(filterActivityByScopes(histories, scopes).map(({ id }) => id).sort()).toEqual([
      'ckb-alice-other-network',
      'evm-alice',
      'solana-bob',
    ]));
  });
});
