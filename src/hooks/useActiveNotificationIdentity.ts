import { useEffect, useMemo, useState } from 'react';
import { useChain } from '@/context/ChainContext';
import { useStealthKeys } from '@/context/StealthKeysContext';
import {
  hashNotificationOwner,
  notificationNetworkForChain,
  type NotificationIdentity,
} from '@/lib/notificationIdentity';

export function useActiveNotificationIdentity(): NotificationIdentity | null {
  const { chain } = useChain();
  const { evmMetaAddress, stellarMetaAddress, solanaMetaAddress, ckbMetaAddress } =
    useStealthKeys();
  const metaAddress =
    chain === 'horizen'
      ? evmMetaAddress
      : chain === 'stellar'
        ? stellarMetaAddress
        : chain === 'solana'
          ? solanaMetaAddress
          : ckbMetaAddress;
  const network = notificationNetworkForChain(chain);
  const [identity, setIdentity] = useState<(NotificationIdentity & { metaAddress: string }) | null>(
    null,
  );

  useEffect(() => {
    let active = true;
    setIdentity(null);
    if (!metaAddress)
      return () => {
        active = false;
      };

    hashNotificationOwner(metaAddress)
      .then((owner) => {
        if (active) setIdentity({ owner, network, metaAddress });
      })
      .catch((error: unknown) => {
        console.error('Failed to derive notification identity:', error);
      });

    return () => {
      active = false;
    };
  }, [metaAddress, network]);

  return useMemo(
    () =>
      identity?.network === network && identity.metaAddress === metaAddress
        ? { owner: identity.owner, network: identity.network }
        : null,
    [identity, metaAddress, network],
  );
}
