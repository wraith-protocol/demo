/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const network = vi.hoisted(() => ({
  name: 'Stellar Testnet',
  networkPassphrase: 'Test SDF Network ; September 2015',
  horizonUrl: '',
  rpcUrl: '',
}));
vi.mock('@/config', () => ({ STELLAR_NETWORK: network }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import Debug from './Debug';

const SECRETS = ['operator', 'hunter2', 'path-api-key', 'query-token'];

describe('Debug endpoints', () => {
  let container: HTMLDivElement;
  let root: Root;
  const writeText = vi.fn(async (_text: string) => undefined);

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    writeText.mockClear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  function render(horizonUrl: string, rpcUrl: string) {
    Object.assign(network, { horizonUrl, rpcUrl });
    act(() => root.render(<Debug />));
  }

  it('keeps credentials out of the DOM and the clipboard', async () => {
    render(
      'https://operator:hunter2@horizon.example.com/?token=query-token',
      'https://operator:hunter2@rpc.example.com/v2/path-api-key?token=query-token',
    );

    expect(container.textContent).toContain('horizon.example.com');
    expect(container.textContent).toContain('rpc.example.com');

    await act(async () => {
      container.querySelectorAll('button').forEach((button) => button.click());
    });
    const copied = writeText.mock.calls.map(([text]) => text);
    expect(copied).toContain('https://[redacted]@horizon.example.com?[redacted]');
    expect(copied).toContain('https://[redacted]@rpc.example.com/v2/[redacted]?[redacted]');

    for (const secret of SECRETS) {
      expect(container.innerHTML).not.toContain(secret);
      expect(copied.join('\n')).not.toContain(secret);
    }
  });

  it('shows public endpoints in full', () => {
    render('https://horizon-testnet.stellar.org', 'https://soroban-testnet.stellar.org');
    expect(container.textContent).toContain('https://horizon-testnet.stellar.org');
    expect(container.textContent).toContain('https://soroban-testnet.stellar.org');
  });

  it('renders malformed endpoints without crashing or echoing them', () => {
    render('https://operator:hunter2@', '');
    expect(container.textContent).toContain('[invalid URL]');
    expect(container.innerHTML).not.toContain('hunter2');
  });
});
