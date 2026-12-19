import { useSyncExternalStore } from 'react';
import {
  getStorageHealth,
  subscribeStorageHealth,
  type StorageHealth,
} from '@/lib/storageResilience';

export function useStorageHealth(): StorageHealth {
  return useSyncExternalStore(subscribeStorageHealth, getStorageHealth, getStorageHealth);
}
