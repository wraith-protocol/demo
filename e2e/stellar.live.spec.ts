import { test, expect } from '@playwright/test';

const HORIZON_TESTNET_URL = 'https://horizon-testnet.stellar.org/';
const SOROBAN_TESTNET_RPC_URL = 'https://soroban-testnet.stellar.org';
const EXPECTED_TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

test.describe('Stellar Live Testnet E2E Checks (optional, credentials-free)', () => {
  test('Horizon testnet root endpoint responds with expected network passphrase', async ({
    request,
  }) => {
    const response = await request.get(HORIZON_TESTNET_URL, {
      headers: { Accept: 'application/json' },
    });

    expect(
      response.ok(),
      `Live Horizon testnet endpoint ${HORIZON_TESTNET_URL} returned HTTP ${response.status()}`,
    ).toBe(true);

    const payload = (await response.json()) as { network_passphrase?: string };
    expect(
      payload.network_passphrase,
      `Expected Horizon testnet passphrase "${EXPECTED_TESTNET_PASSPHRASE}"`,
    ).toBe(EXPECTED_TESTNET_PASSPHRASE);
  });

  test('Soroban testnet RPC getHealth endpoint reports healthy status', async ({ request }) => {
    const response = await request.post(SOROBAN_TESTNET_RPC_URL, {
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'getHealth',
      },
    });

    expect(
      response.ok(),
      `Live Soroban testnet RPC ${SOROBAN_TESTNET_RPC_URL} returned HTTP ${response.status()}`,
    ).toBe(true);

    const payload = (await response.json()) as { result?: { status?: string } };
    expect(
      payload.result?.status,
      'Expected Soroban testnet RPC getHealth result.status to be "healthy"',
    ).toBe('healthy');
  });
});
