import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { STELLAR_NETWORK } from '@/config';
import { ACTIVITY_STORAGE_KEY, createResilientStorage } from '@/lib/storageResilience';

export type ActivityKind =
  | 'stealth-send'
  | 'stealth-receive'
  | 'withdrawal'
  | 'name-registration'
  | 'vault-claim';
export type ActivityStatus = 'pending' | 'confirmed' | 'failed';
export type ActivityDirection = 'in' | 'out';

export interface ActivityEntry {
  id: string; // usually tx hash
  chain: string; // e.g., 'stellar'
  wallet: string; // the connected wallet address
  network?: string;
  kind: ActivityKind;
  direction: ActivityDirection;
  status: ActivityStatus;
  amount?: string;
  token?: string;
  recipient?: string;
  metadata?: any;
  timestamp: number;
}

interface ActivityState {
  entries: ActivityEntry[];
  addEntry: (entry: ActivityEntry) => void;
  updateStatus: (id: string, status: ActivityStatus) => void;
  clearHistory: (chain: string, wallet: string, network?: string) => void;
  clearAll: () => void;
  pollPending: (wallet?: string, network?: string) => Promise<void>;
}

export const useActivityStore = create<ActivityState>()(
  persist(
    (set, get) => ({
      entries: [],
      addEntry: (entry) =>
        set((state) => {
          // Prevent duplicates by id
          const existing = state.entries.find((e) => e.id === entry.id);
          if (existing) return state;
          return { entries: [entry, ...state.entries] };
        }),
      updateStatus: (id, status) =>
        set((state) => ({
          entries: state.entries.map((e) => (e.id === id ? { ...e, status } : e)),
        })),
      clearHistory: (chain, wallet, network) =>
        set((state) => {
          if (!wallet) return state;
          return {
            entries: state.entries.filter(
              (e) =>
                !(
                  e.wallet === wallet &&
                  (chain === 'all' || !chain || e.chain === chain) &&
                  (network === undefined || activityNetwork(e) === network)
                ),
            ),
          };
        }),
      clearAll: () => set({ entries: [] }),
      pollPending: async (wallet, network) => {
        const { entries, updateStatus } = get();
        const pendingTxs = entries.filter(
          (entry) =>
            entry.status === 'pending' &&
            entry.chain === 'stellar' &&
            (!wallet || entry.wallet === wallet) &&
            (!network || activityNetwork(entry) === network),
        );

        for (const tx of pendingTxs) {
          try {
            const res = await fetch(`${STELLAR_NETWORK.horizonUrl}/transactions/${tx.id}`);
            if (res.ok) {
              const data = await res.json();
              if (data.successful) {
                updateStatus(tx.id, 'confirmed');
              } else {
                updateStatus(tx.id, 'failed');
              }
            } else if (res.status === 404) {
              // If it's older than 5 minutes and still 404, mark as failed
              if (Date.now() - tx.timestamp > 5 * 60 * 1000) {
                updateStatus(tx.id, 'failed');
              }
            } else {
              // Some other error, maybe Horizon is down, don't change status
            }
          } catch (e) {
            // Ignore fetch errors to keep polling next time
          }
        }
      },
    }),
    {
      name: ACTIVITY_STORAGE_KEY,
      storage: createJSONStorage(() => createResilientStorage(ACTIVITY_STORAGE_KEY)),
      partialize: (state) => ({ entries: state.entries }),
    },
  ),
);
