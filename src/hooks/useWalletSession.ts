import { useLayoutEffect, useMemo, useRef } from 'react';

export class WalletContextChangedError extends Error {
  constructor() {
    super('Your wallet changed. Review and confirm the operation again.');
    this.name = 'WalletContextChangedError';
  }
}

export interface WalletOperation {
  isCurrent: () => boolean;
  assertCurrent: () => void;
  run: <T>(action: () => Promise<T>) => Promise<T>;
}

/** Bind an async operation to the account, network and provider that started it. */
export function useWalletSession(context: readonly unknown[]) {
  const current = useRef({ context, active: true, generation: 0 });
  if (
    context.length !== current.current.context.length ||
    context.some((value, index) => !Object.is(value, current.current.context[index]))
  ) {
    current.current = { context, active: true, generation: 0 };
  }
  const token = current.current;

  useLayoutEffect(() => {
    token.active = true;
    return () => {
      token.active = false;
      token.generation += 1;
    };
  }, [token]);

  return useMemo(
    () => ({
      capture(): WalletOperation {
        const generation = token.generation;
        const isCurrent = () =>
          current.current === token && token.active && token.generation === generation;
        const assertCurrent = () => {
          if (!isCurrent()) throw new WalletContextChangedError();
        };
        return {
          isCurrent,
          assertCurrent,
          async run(action) {
            assertCurrent();
            const result = await action();
            assertCurrent();
            return result;
          },
        };
      },
    }),
    [token],
  );
}
