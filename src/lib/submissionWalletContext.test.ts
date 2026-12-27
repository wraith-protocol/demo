import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred, walletTransitions } from '@/test/walletConformance';
import {
  getSubmissionRecord,
  reserveSubmissionOperationId,
  submitChainTransactionOnce,
  submitStellarTransactionOnce,
  reconcileChainSubmission,
  type ChainTxIdentity,
  type SubmissionScope,
  type ChainSubmissionAdapter,
  type PreparedChainSubmission,
  type ReconcileVerdict,
} from './submissionIdempotency';
import { restoreStorage, useMemoryStorage } from './submissionTestUtils';

beforeEach(useMemoryStorage);
afterEach(restoreStorage);

it('discards an unbroadcast Stellar envelope when context changes while persisting it', async () => {
  const operationId = await reserveSubmissionOperationId('stellar send');
  let current = true;
  const original = localStorage.setItem.bind(localStorage);
  vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    original(key, value);
    if (value.includes('"status":"submitting"')) current = false;
  });
  const submit = vi.fn(async () => 'hash');
  await expect(
    submitStellarTransactionOnce(operationId, 'hash', 'signed-envelope', submit, undefined, () => {
      if (!current) throw new Error('Wallet changed');
    }),
  ).rejects.toThrow('Wallet changed');
  expect(submit).not.toHaveBeenCalled();
  expect(getSubmissionRecord(operationId)).toMatchObject({ status: 'prepared' });
  expect(getSubmissionRecord(operationId)?.signedEnvelope).toBeUndefined();
});

const cases: { scope: SubmissionScope; identity: ChainTxIdentity }[] = [
  {
    scope: { chain: 'evm', network: '1', account: 'account-a' },
    identity: { kind: 'evm', chainId: 1, from: 'account-a', nonce: 7 },
  },
  {
    scope: { chain: 'solana', network: 'testnet', account: 'account-a' },
    identity: {
      kind: 'solana',
      cluster: 'testnet',
      from: 'account-a',
      signature: 'sig',
      blockhash: 'block',
      lastValidBlockHeight: 100,
      signedTx: 'bytes',
    },
  },
  {
    scope: { chain: 'ckb', network: 'testnet', account: 'account-a' },
    identity: {
      kind: 'ckb',
      network: 'testnet',
      from: 'account-a',
      txHash: 'hash',
      signedTx: 'bytes',
      inputs: ['input:0'],
    },
  },
];

describe.each(cases)('$scope.chain submission wallet context', ({ scope, identity }) => {
  it.each(walletTransitions)(
    'does not persist or broadcast a signature returned after %s',
    async () => {
      const operationId = await reserveSubmissionOperationId('send');
      let current = true;
      const assertContext = () => {
        if (!current) throw new Error('Wallet changed');
      };
      const reply = deferred<PreparedChainSubmission>();
      const started = deferred<void>();
      const broadcast = vi.fn(async () => 'hash');
      const adapter: ChainSubmissionAdapter = {
        reconcile: vi.fn(),
        classifyBroadcastError: () => 'ambiguous',
      };
      const pending = submitChainTransactionOnce({
        operationId,
        scope,
        adapter,
        assertContext,
        prepare: async () => {
          started.resolve();
          return reply.promise;
        },
      });
      const assertion = expect(pending).rejects.toThrow('Wallet changed');
      await started.promise;
      current = false;
      reply.resolve({ identity, broadcast });
      await assertion;
      expect(broadcast).not.toHaveBeenCalled();
      expect(getSubmissionRecord(operationId)).toMatchObject({ status: 'prepared' });
      expect(getSubmissionRecord(operationId)?.identity).toBeUndefined();
    },
  );

  it('rechecks context after an operation lock wait before preparing another transaction', async () => {
    const operationId = await reserveSubmissionOperationId('send');
    const reply = deferred<string>();
    const entered = deferred<void>();
    const adapter: ChainSubmissionAdapter = {
      reconcile: vi.fn(),
      classifyBroadcastError: () => 'ambiguous',
    };
    const first = submitChainTransactionOnce({
      operationId,
      scope,
      adapter,
      prepare: async () => ({
        identity,
        broadcast: () => {
          entered.resolve();
          return reply.promise;
        },
      }),
    });
    await entered.promise;
    let current = true;
    const prepare = vi.fn();
    const second = submitChainTransactionOnce({
      operationId,
      scope,
      adapter,
      prepare,
      assertContext: () => {
        if (!current) throw new Error('Wallet changed');
      },
    });
    const assertion = expect(second).rejects.toThrow('Wallet changed');
    current = false;
    reply.resolve('hash');
    await first;
    await assertion;
    expect(prepare).not.toHaveBeenCalled();
    expect(getSubmissionRecord(operationId)?.txHash).toBe('hash');
  });

  it('does not rebroadcast after context changes during reconciliation', async () => {
    const operationId = await reserveSubmissionOperationId('send');
    const reply = deferred<ReconcileVerdict>();
    const entered = deferred<void>();
    const adapter: ChainSubmissionAdapter = {
      reconcile: async () => {
        entered.resolve();
        return reply.promise;
      },
      classifyBroadcastError: () => 'ambiguous',
      rebroadcast: vi.fn(),
    };
    await submitChainTransactionOnce({
      operationId,
      scope,
      adapter,
      prepare: async () => ({ identity, broadcast: async () => 'hash' }),
    });
    let current = true;
    const pending = reconcileChainSubmission(operationId, scope, adapter, () => {
      if (!current) throw new Error('Wallet changed');
    });
    const assertion = expect(pending).rejects.toThrow('Wallet changed');
    await entered.promise;
    current = false;
    reply.resolve({ state: 'pending' });
    await assertion;
    expect(adapter.rebroadcast).not.toHaveBeenCalled();
    expect(getSubmissionRecord(operationId)?.txHash).toBe('hash');
  });
});
