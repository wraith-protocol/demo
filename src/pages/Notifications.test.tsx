/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import i18n from '@/i18n';
import Notifications from './Notifications';
import { useNotificationsStore } from '@/stores/notificationsStore';

describe('Notifications localization', () => {
  beforeEach(async () => {
    useNotificationsStore.setState({ notifications: [] });
    await i18n.changeLanguage('en');
  });

  it('switches visible controls and live filtering while the locale changes', async () => {
    useNotificationsStore.getState().addNotification({
      id: 'payment-1',
      title: 'Payment received',
      body: 'You received 2 XLM',
      timestamp: Date.now(),
      amount: '2',
      asset: 'XLM',
      sender: 'GTEST',
    });

    render(<Notifications />);

    expect(screen.getByRole('heading', { name: /Notifications/ })).toBeTruthy();
    expect(screen.getByPlaceholderText('Search amount, asset, sender, message…')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Unread only'));
    await act(async () => {
      await i18n.changeLanguage('es');
    });

    expect(screen.getByRole('heading', { name: /Notificaciones/ })).toBeTruthy();
    expect(screen.getByPlaceholderText('Buscar monto, activo, remitente o mensaje…')).toBeTruthy();
    expect((screen.getByLabelText('Solo no leídas') as HTMLInputElement).checked).toBe(true);
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
  });

  it('localizes row actions and announces the action in the selected locale', async () => {
    useNotificationsStore.getState().addNotification({
      id: 'payment-2',
      title: 'Payment received',
      body: 'You received 1 XLM',
      timestamp: Date.now(),
    });
    await i18n.changeLanguage('es');

    render(<Notifications />);
    fireEvent.click(screen.getByRole('button', { name: 'Marcar como leída' }));

    expect(screen.getByRole('button', { name: 'Marcar como no leída' })).toBeTruthy();
    expect(
      screen
        .getAllByRole('status')
        .some((node) => node.textContent?.includes('marcada como leída')),
    ).toBe(true);
  });
});
