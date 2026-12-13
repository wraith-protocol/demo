/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/config', () => ({
  STELLAR_NETWORK: {
    name: 'Futurenet',
    horizonUrl: 'https://ops:hunter2@horizon.example.com/horizon?api_key=SECRET123',
    rpcUrl: 'https://soroban.example.com/rpc#token=SECRET456',
  },
}));

vi.mock('@wraith-protocol/sdk/chains/stellar', () => ({
  getDeployment: () => ({ contracts: { announcer: 'CAAA', names: 'CBBB' } }),
}));

vi.mock('@/components/StellarLink', () => ({
  StellarLink: ({ value }: { value: string }) => <span>{value}</span>,
}));

import Debug from '@/pages/Debug';

describe('Debug page endpoints', () => {
  it('renders hosts without userinfo, query or fragment credentials', () => {
    const { container } = render(<Debug />);
    const text = container.textContent ?? '';

    expect(text).toContain('horizon.example.com');
    expect(text).toContain('soroban.example.com');
    expect(text).toContain('credentials hidden');
    expect(text).not.toContain('SECRET123');
    expect(text).not.toContain('SECRET456');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('ops:hunter2');
  });

  it('copies the sanitised value rather than the configured URL', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(<Debug />);
    const [first] = screen.getAllByRole('button', { name: /copy/i });
    fireEvent.click(first);
    await Promise.resolve();

    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied).toContain('horizon.example.com');
    expect(copied).not.toContain('SECRET123');
    expect(copied).not.toContain('hunter2');
  });
});
