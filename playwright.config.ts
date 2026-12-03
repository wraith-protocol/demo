import { defineConfig, devices } from '@playwright/test';

/**
 * See https://playwright.dev/docs/test-configuration.
 *
 * Every project runs against `vite preview` on the production build (the same
 * artifact `pnpm build` produces) rather than the Vite dev server. In dev,
 * each lazy route/chunk is compiled on first request, and the wallet SDKs
 * (wagmi/RainbowKit, stellar-sdk, wallet-adapter, ckb-ccc) behind /send and
 * /receive take long enough to compile that specs spent their whole timeout
 * waiting for `RouteFallback`. The build must exist before `playwright test`
 * runs: `pnpm build && pnpm test`.
 */
export default defineConfig({
  testDir: '.',
  testMatch: ['**/tests/**/*.spec.ts', '**/e2e/**/*.spec.ts'],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',
  use: {
    baseURL: 'http://127.0.0.1:5174',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      // The app's service worker would bypass page.route() mocks (Firefox
      // included), so keep the mocked matrix on the plain network stack.
      use: { ...devices['Desktop Chrome'], serviceWorkers: 'block' },
      testIgnore: ['**/e2e/pwa-*.spec.ts'],
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'], serviceWorkers: 'block' },
      testIgnore: ['**/e2e/pwa-*.spec.ts'],
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'], serviceWorkers: 'block' },
      testIgnore: ['**/e2e/pwa-*.spec.ts'],
    },
    // PWA tests need a production build (the SW is disabled in dev mode).
    // They run only on Chromium, which has the most complete SW + Cache API
    // support required for the offline-reload scenario. Service workers must
    // stay allowed here (inheriting the matrix projects' 'block' would leave
    // every pwa spec without a registration to activate).
    {
      name: 'pwa-chromium',
      use: { ...devices['Desktop Chrome'] },
      testMatch: ['**/e2e/pwa-*.spec.ts'],
    },
  ],
  webServer: [
    {
      // The pwa-chromium project points at the preview server. The build must
      // have run before `playwright test` is invoked (pnpm build && pnpm test).
      command: 'pnpm preview --port 5174 --host 127.0.0.1',
      url: 'http://127.0.0.1:5174',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
