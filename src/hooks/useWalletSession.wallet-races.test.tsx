import { StrictMode, useEffect } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deferred, walletTransitions } from '@/test/walletConformance';
import {
  useWalletSession,
  WalletContextChangedError,
  type WalletOperation,
} from './useWalletSession';

afterEach(cleanup);

describe.each(['stellar', 'evm', 'solana', 'ckb'])('%s wallet operation conformance', (chain) => {
  it.each(walletTransitions)(
    'invalidates simulation, signing, scanning and submission on %s',
    async (change) => {
      const initial = { connected: true, account: 'a', network: 'testnet', provider: {} };
      const { result, rerender } = renderHook(
        ({ context }) =>
          useWalletSession([
            chain,
            context.connected,
            context.account,
            context.network,
            context.provider,
          ]),
        { initialProps: { context: initial } },
      );
      const stages = ['simulation', 'signing', 'scanning', 'submission'].map(() => {
        const reply = deferred<string>();
        const operation = result.current.capture();
        const publish = vi.fn();
        const pending = operation
          .run(() => reply.promise)
          .then(publish)
          .catch((error) => error);
        return { reply, pending, publish };
      });
      const next = { ...initial };
      if (change === 'disconnect') next.connected = false;
      if (change === 'account') next.account = 'b';
      if (change === 'network') next.network = 'mainnet';
      if (change === 'provider') next.provider = {};
      rerender({ context: next });
      for (const stage of stages) {
        stage.reply.resolve('late response');
        expect(await stage.pending).toBeInstanceOf(WalletContextChangedError);
        expect(stage.publish).not.toHaveBeenCalled();
      }
      const fresh = result.current.capture();
      const sign = vi.fn(async () => 'fresh approval');
      await expect(fresh.run(sign)).resolves.toBe('fresh approval');
      expect(sign).toHaveBeenCalledOnce();
    },
  );
});

it('never revives an operation after account A → B → A', () => {
  const { result, rerender } = renderHook(({ account }) => useWalletSession([account]), {
    initialProps: { account: 'a' },
  });
  const old = result.current.capture();
  rerender({ account: 'b' });
  rerender({ account: 'a' });
  expect(old.isCurrent()).toBe(false);
  expect(result.current.capture().isCurrent()).toBe(true);
});

it('invalidates StrictMode replayed effects and unmounted operations', async () => {
  const captured: WalletOperation[] = [];
  const { result, unmount } = renderHook(
    () => {
      const session = useWalletSession(['account']);
      useEffect(() => {
        captured.push(session.capture());
      }, [session]);
      return session;
    },
    { wrapper: StrictMode },
  );
  expect(captured.length).toBeGreaterThanOrEqual(2);
  expect(captured[0].isCurrent()).toBe(false);
  expect(captured[captured.length - 1].isCurrent()).toBe(true);
  const operation = result.current.capture();
  unmount();
  const sign = vi.fn(async () => 'signature');
  await expect(operation.run(sign)).rejects.toBeInstanceOf(WalletContextChangedError);
  expect(sign).not.toHaveBeenCalled();
});

it('propagates a rejection without publishing a result and permits a new explicit operation', async () => {
  const { result } = renderHook(() => useWalletSession(['account']));
  const reply = deferred<string>();
  const pending = result.current.capture().run(() => reply.promise);
  const assertion = expect(pending).rejects.toThrow('User rejected');
  await act(async () => reply.reject(new Error('User rejected')));
  await assertion;
  await expect(result.current.capture().run(async () => 'approved')).resolves.toBe('approved');
});
