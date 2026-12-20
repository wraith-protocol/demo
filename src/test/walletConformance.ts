/** Deterministic provider replies: tests decide exactly when the wallet responds. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

export const walletTransitions = ['disconnect', 'account', 'network', 'provider'] as const;
export type WalletTransition = (typeof walletTransitions)[number];
