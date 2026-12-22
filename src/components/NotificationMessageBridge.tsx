import { useEffect } from 'react';
import { useNotificationsStore } from '@/stores/notificationsStore';
import { validateWorkerMessage } from '@/lib/workerProtocol';
import { useActiveNotificationIdentity } from '@/hooks/useActiveNotificationIdentity';

export function NotificationMessageBridge() {
  const addNotification = useNotificationsStore((state) => state.addNotification);
  const identity = useActiveNotificationIdentity();

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    let cancelled = false;
    let worker: ServiceWorker | null = null;
    const syncIdentity = async () => {
      const registration = await navigator.serviceWorker.ready;
      if (cancelled) return;
      worker = registration.active;
      worker?.postMessage({ type: 'SET_ACTIVE_NOTIFICATION_IDENTITY', identity });
    };

    syncIdentity().catch((error: unknown) => {
      console.error('Failed to sync active notification identity:', error);
    });

    return () => {
      cancelled = true;
      worker?.postMessage({ type: 'SET_ACTIVE_NOTIFICATION_IDENTITY', identity: null });
    };
  }, [identity]);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    const handleMessage = (event: MessageEvent) => {
      const validation = validateWorkerMessage(event.data);
      if (!validation.valid || validation.data.type !== 'WRAITH_NOTIFICATION') return;

      const { payload, timestamp } = validation.data;
      addNotification({
        id: payload.id,
        owner: payload.owner,
        network: payload.network,
        title: payload.title,
        body: payload.body,
        timestamp,
        amount: payload.amount,
        asset: payload.asset,
        sender: payload.sender,
      });
    };

    navigator.serviceWorker.addEventListener('message', handleMessage);
    return () => navigator.serviceWorker.removeEventListener('message', handleMessage);
  }, [addNotification]);

  return null;
}
