import type { NotificationIdentity } from '@/lib/notificationIdentity';

export interface RelayTarget extends NotificationIdentity {
  relayUrl: string;
}

export interface RelayLifecycleDependencies {
  unsubscribe: (identity: NotificationIdentity, relayUrl: string) => Promise<void>;
  subscribe: (identity: NotificationIdentity, relayUrl: string) => Promise<void>;
}

function sameTarget(previous: RelayTarget | null, next: RelayTarget | null): boolean {
  return (
    (previous === null && next === null) ||
    (!!previous &&
      !!next &&
      previous.owner === next.owner &&
      previous.network === next.network &&
      previous.relayUrl === next.relayUrl)
  );
}

export async function replaceNotificationRelaySubscription(
  previous: RelayTarget | null,
  next: RelayTarget | null,
  dependencies: RelayLifecycleDependencies,
): Promise<void> {
  if (sameTarget(previous, next)) return;
  if (previous) await dependencies.unsubscribe(previous, previous.relayUrl);
  if (next) await dependencies.subscribe(next, next.relayUrl);
}
