# Playwright E2E Test Suite

This directory contains the end-to-end (E2E) integration test suite for the Wraith Protocol Demo app, specifically focusing on Stellar stealth payments.

## Directory Structure

```
e2e/
├── fixtures.ts          # Shared test fixtures (mocked Freighter, Horizon, Soroban RPC, Clipboard)
├── stellar.spec.ts      # Deterministic Stellar E2E scenarios (required, never skips)
├── stellar.live.spec.ts # Optional live Stellar testnet checks (separate stellar-live project)
└── README.md            # This documentation
```

## Running Tests

First, install the Playwright browser binaries:

```bash
pnpm playwright install
```

### Run deterministic Stellar E2E tests (no credentials, never skips)

```bash
pnpm test:e2e:stellar
```

### Run optional live Stellar testnet checks (separate project)

```bash
pnpm test:e2e:stellar:live
```

### Run all tests (headless, all browsers)

```bash
pnpm test:e2e
```

### Run tests in interactive UI mode

This starts the Playwright test runner UI, enabling step-by-step visual debugging:

```bash
pnpm test:e2e:ui
```

### Debug a specific test

```bash
pnpm playwright test e2e/stellar.spec.ts --project=chromium --debug
```

---

## How It Works (Mocking Architecture)

Since interacting with real wallet extensions (like Freighter) and testnet contracts can be slow and unpredictable, we use a completely local, deterministic mocking architecture defined in `e2e/fixtures.ts`.

### 1. Mocking Freighter Wallet (`freighter` fixture)

The E2E suite updates `src/context/StellarWalletContext.tsx` to check for `window.freighterMock`. If present, it uses this mock instead of dynamically importing `@stellar/freighter-api`.

In your spec, configure the mock wallet:

```typescript
await freighter.mock({
  isConnected: true,
  address: 'GDTESTING...',
  signedMessage: '...', // Mock signature payload (base64)
});
```

### 2. Mocking Network Calls (`horizon` fixture)

The `horizon` fixture intercepts HTTP requests made by the page:

- `GET https://horizon-testnet.stellar.org/accounts/*` maps to your configured balance/sequence.
- `POST https://horizon-testnet.stellar.org/transactions` returns successful or failed transaction responses.
- `POST https://soroban-testnet.stellar.org` intercepts Soroban JSON-RPC calls, resolving contract states and simulate/send/get transactions.

In your spec:

```typescript
await horizon.mock({
  accountExists: true,
  accountBalance: '500',
  txSuccess: true,
  txHash: 'tx_hash_123',
});
```

To mock custom contract announcements (e.g. stealth address events), pass them under `sorobanEvents`:

```typescript
await horizon.mock({
  sorobanEvents: [
    {
      schemeId: 1,
      stealthAddress: 'GDQ...',
      caller: 'GDT...',
      ephemeralPubKey: new Uint8Array(32),
      viewTag: 123,
    },
  ],
});
```

### 3. Mocking Clipboard (`clipboard` fixture)

To avoid browser-specific clipboard permission differences (such as headless Firefox and WebKit lacking `navigator.clipboard.readText()`), `e2e/fixtures.ts` provides a deterministic `clipboard` fixture that stubs `navigator.clipboard` in-page before navigation:

```typescript
await clipboard.mock();
await page.goto('/receive');
await page.getByRole('button', { name: 'Copy' }).first().click();
const copied = await clipboard.readText();
```

If `clipboard.readText()` or `clipboard.writeText()` is called without first installing `await clipboard.mock()`, the fixture fails with an explicit missing-fixture error instead of silently passing or skipping.

---

## How to Add a New Spec

1. **Create a spec file**: Add a new file `e2e/your-feature.spec.ts`.
2. **Import test and expect**: Use the custom fixtures:
   ```typescript
   import { test, expect } from './fixtures';
   ```
3. **Write the test structure**:

   ```typescript
   test.describe('My Feature E2E Suite', () => {
     test('Scenario title', async ({ page, freighter, horizon }) => {
       // 1. Mock wallet and network state
       await freighter.mock({ isConnected: true });
       await horizon.mock({ accountBalance: '100' });

       // 2. Perform page interactions
       await page.goto('/send');
       // ...

       // 3. Assert states
       await expect(page.getByText('Success')).toBeVisible();
     });
   });
   ```

4. **Register or run**: Playwright automatically finds any files ending in `.spec.ts` in the `e2e/` folder.

## Transaction-aware PWA updates

Run `pnpm build && pnpm test:pwa` for the production worker tests. The update
suite starts an isolated server on port 5178, builds `fixtures/pwa-update` under
`dist/`, and uses the production update prompt, draft persistence, submission
idempotency and service worker. Wallet/RPC lifecycle boundaries are deterministic;
no real funds or wallet extensions are used. Deployments change the served worker
bytes so tests exercise actual installation, waiting, activation and reload.

Coverage includes idle, simulation, signing, submission, reconciliation, offline
updates, busy sibling tabs, cache cleanup, draft preservation, duplicate submission
prevention and incompatible API/persisted schema recovery.
