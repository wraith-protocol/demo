import { act, cleanup, render } from '@testing-library/react';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred, walletTransitions, type WalletTransition } from '@/test/walletConformance';
import { AutoSign } from './AutoSign';

const fixture = vi.hoisted(() => ({
  chain: 'horizen',
  evm: {} as any,
  stellar: {} as any,
  solana: {} as any,
  ckb: {} as any,
  connection: {} as any,
  client: {} as any,
  keys: {} as any,
  sign: vi.fn(),
  derive: vi.fn(() => ({ spendingPubKey: 'public-spend', viewingPubKey: 'public-view' })),
}));
vi.mock('wagmi', () => ({
  useAccount: () => fixture.evm,
  useConnectorClient: () => ({ data: fixture.client }),
  useSignMessage: () => ({ signMessageAsync: fixture.sign }),
}));
vi.mock('@solana/wallet-adapter-react', () => ({
  useWallet: () => fixture.solana,
  useConnection: () => ({ connection: fixture.connection }),
}));
vi.mock('@ckb-ccc/connector-react', () => ({
  ccc: { useCcc: () => fixture.ckb, useSigner: () => fixture.ckb.signer },
}));
vi.mock('@/context/StellarWalletContext', () => ({ useStellarWallet: () => fixture.stellar }));
vi.mock('@/context/ChainContext', () => ({ useChain: () => ({ chain: fixture.chain }) }));
vi.mock('@/context/StealthKeysContext', () => ({ useStealthKeys: () => fixture.keys }));
vi.mock('@wraith-protocol/sdk/chains/evm', () => ({
  deriveStealthKeys: fixture.derive,
  encodeStealthMetaAddress: () => 'meta',
  STEALTH_SIGNING_MESSAGE: 'approve',
}));
vi.mock('@wraith-protocol/sdk/chains/stellar', () => ({
  deriveStealthKeys: fixture.derive,
  encodeStealthMetaAddress: () => 'meta',
  STEALTH_SIGNING_MESSAGE: 'approve',
}));
vi.mock('@wraith-protocol/sdk/chains/solana', () => ({
  deriveStealthKeys: fixture.derive,
  encodeStealthMetaAddress: () => 'meta',
  STEALTH_SIGNING_MESSAGE: 'approve',
}));
vi.mock('@wraith-protocol/sdk/chains/ckb', () => ({
  deriveStealthKeys: fixture.derive,
  encodeStealthMetaAddress: () => 'meta',
  STEALTH_SIGNING_MESSAGE: 'approve',
}));

function transition(change: WalletTransition) {
  switch (fixture.chain) {
    case 'horizen':
      if (change === 'disconnect') fixture.evm.isConnected = false;
      if (change === 'account') fixture.evm.address = 'account-b';
      if (change === 'network') fixture.evm.chainId = 2;
      if (change === 'provider') fixture.client = {};
      break;
    case 'stellar':
      if (change === 'disconnect') fixture.stellar.isConnected = false;
      if (change === 'account') fixture.stellar.address = 'account-b';
      if (change === 'network') fixture.stellar.freighterNetwork = 'other-network';
      if (change === 'provider')
        fixture.stellar.signMessage = (...args: unknown[]) => fixture.sign(...args);
      break;
    case 'solana':
      if (change === 'disconnect') fixture.solana.connected = false;
      if (change === 'account') fixture.solana.publicKey = { toBase58: () => 'account-b' };
      if (change === 'network') fixture.connection = { rpcEndpoint: 'other-network' };
      if (change === 'provider') fixture.solana.wallet = { adapter: {} };
      break;
    case 'ckb':
      if (change === 'disconnect') fixture.ckb.wallet = null;
      if (change === 'account')
        fixture.ckb.signer = {
          ...fixture.ckb.signer,
          getRecommendedAddress: async () => 'account-b',
        };
      if (change === 'network') fixture.ckb.client = {};
      if (change === 'provider') fixture.ckb.signer = { ...fixture.ckb.signer };
  }
}

async function approveDelay() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
}

describe.each(['horizen', 'stellar', 'solana', 'ckb'])(
  '%s wallet conformance: key signing',
  (chain) => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.clearAllMocks();
      fixture.chain = chain;
      fixture.evm = { isConnected: true, address: 'account-a', chainId: 1, connector: {} };
      fixture.client = {};
      fixture.stellar = {
        isConnected: true,
        address: 'account-a',
        freighterNetwork: 'testnet',
        isNetworkMismatch: false,
        signMessage: fixture.sign,
      };
      fixture.solana = {
        connected: true,
        publicKey: { toBase58: () => 'account-a' },
        wallet: { adapter: {} },
        signMessage: fixture.sign,
      };
      fixture.connection = { rpcEndpoint: 'testnet' };
      fixture.ckb = {
        wallet: {},
        signer: {
          client: {},
          getRecommendedAddress: async () => 'account-a',
          signMessageRaw: fixture.sign,
        },
      };
      fixture.keys = {};
      for (const name of ['Evm', 'Stellar', 'Solana', 'Ckb']) {
        fixture.keys[`set${name}Keys`] = vi.fn();
        fixture.keys[`set${name}MetaAddress`] = vi.fn();
        fixture.keys[`clear${name}`] = vi.fn();
      }
    });
    afterEach(() => {
      cleanup();
      vi.useRealTimers();
    });

    it.each(walletTransitions)(
      'discards a delayed signature after %s and clears cached keys',
      async (change) => {
        const reply = deferred<any>();
        fixture.sign.mockReturnValue(reply.promise);
        const view = render(<AutoSign />);
        await approveDelay();
        expect(fixture.sign).toHaveBeenCalledTimes(1);
        transition(change);
        view.rerender(<AutoSign />);
        await act(async () => reply.resolve('0xsignature'));
        expect(fixture.derive).not.toHaveBeenCalled();
        const name = chain === 'horizen' ? 'Evm' : chain[0].toUpperCase() + chain.slice(1);
        expect(fixture.keys[`set${name}Keys`]).not.toHaveBeenCalled();
        expect(fixture.keys[`clear${name}`]).toHaveBeenCalledTimes(2);
      },
    );

    it('requires a new approval after a provider replacement; the old request cannot block it', async () => {
      const old = deferred<any>();
      const fresh = deferred<any>();
      fixture.sign.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
      const view = render(<AutoSign />);
      await approveDelay();
      transition('provider');
      view.rerender(<AutoSign />);
      await approveDelay();
      expect(fixture.sign).toHaveBeenCalledTimes(2);
      await act(async () => old.resolve('old-signature'));
      expect(fixture.derive).not.toHaveBeenCalled();
      await act(async () => fresh.resolve('0xfresh-signature'));
      expect(fixture.derive).toHaveBeenCalledTimes(1);
    });

    it('accepts a delayed response only while the original session is current', async () => {
      const reply = deferred<any>();
      fixture.sign.mockReturnValue(reply.promise);
      const view = render(<AutoSign />);
      await approveDelay();
      view.rerender(<AutoSign />);
      expect(fixture.derive).not.toHaveBeenCalled();
      await act(async () => reply.resolve('0xsignature'));
      expect(fixture.derive).toHaveBeenCalledTimes(1);
    });

    it('rechecks the wallet at the final key commit boundary', async () => {
      const reply = deferred<any>();
      fixture.sign.mockReturnValue(reply.promise);
      const view = render(<AutoSign />);
      await approveDelay();
      await act(async () => {
        reply.resolve('0xsignature');
        queueMicrotask(() => {
          transition('provider');
          flushSync(() => view.rerender(<AutoSign />));
        });
      });
      expect(fixture.derive).not.toHaveBeenCalled();
    });

    it('handles rejection without caching keys or repeatedly prompting', async () => {
      fixture.sign.mockRejectedValue(new Error('User rejected request'));
      const view = render(<AutoSign />);
      await approveDelay();
      view.rerender(<AutoSign />);
      await approveDelay();
      expect(fixture.sign).toHaveBeenCalledTimes(1);
      expect(fixture.derive).not.toHaveBeenCalled();
    });

    it('ignores a signature after unmount', async () => {
      const reply = deferred<any>();
      fixture.sign.mockReturnValue(reply.promise);
      const view = render(<AutoSign />);
      await approveDelay();
      view.unmount();
      await act(async () => reply.resolve('0xsignature'));
      expect(fixture.derive).not.toHaveBeenCalled();
    });

    if (chain === 'ckb') {
      it('checks the account again when the same signer changes account during approval', async () => {
        const reply = deferred<any>();
        fixture.sign.mockReturnValue(reply.promise);
        render(<AutoSign />);
        await approveDelay();
        fixture.ckb.signer.getRecommendedAddress = async () => 'account-b';
        await act(async () => reply.resolve('0xsignature'));
        expect(fixture.derive).not.toHaveBeenCalled();
        expect(fixture.keys.setCkbKeys).not.toHaveBeenCalled();
      });
    }
  },
);
