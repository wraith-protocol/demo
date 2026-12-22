/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import i18n from '@/i18n';
import { UpdatePrompt } from './UpdatePrompt';

const updateState = vi.hoisted(() => ({
  promptVisible: true,
  applying: false,
  blockedReason: null as string | null,
  compatibilityError: null as string | null,
  error: null as string | null,
  applyUpdate: vi.fn(),
  dismiss: vi.fn(),
}));

vi.mock('@/hooks/useAppUpdate', () => ({
  useAppUpdate: () => updateState,
}));

describe('UpdatePrompt localization', () => {
  beforeEach(async () => {
    updateState.promptVisible = true;
    updateState.applying = false;
    updateState.blockedReason = null;
    updateState.compatibilityError = null;
    updateState.error = null;
    await i18n.changeLanguage('en');
  });

  it('switches controls and live-region labels between locales', async () => {
    const { rerender } = render(<UpdatePrompt />);

    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Application update' })).toBeTruthy();

    await act(async () => {
      await i18n.changeLanguage('es');
    });
    rerender(<UpdatePrompt />);

    expect(screen.getByRole('button', { name: 'Recargar' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Más tarde' })).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Actualización de la aplicación' })).toBeTruthy();
  });

  it('localizes update recovery errors instead of exposing English strings', async () => {
    updateState.error =
      'An open tab is busy or could not save its draft. Finish its transaction or close that tab, then try Reload again.';
    await act(async () => {
      await i18n.changeLanguage('es');
    });

    render(<UpdatePrompt />);

    expect(screen.getByRole('alert').textContent).toContain('Una pestaña abierta está ocupada');
  });
});
