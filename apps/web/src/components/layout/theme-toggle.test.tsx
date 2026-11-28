import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { THEME_STORAGE_KEY } from '@/app/providers';
import { renderWithProviders } from '@/test/render';
import { ThemeToggle } from './theme-toggle';

afterEach(() => document.documentElement.classList.remove('dark', 'light'));

describe('ThemeToggle', () => {
  it('defaults to the system theme and persists an explicit choice', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ThemeToggle />);

    await user.click(await screen.findByRole('button', { name: 'Change theme' }));
    expect((await screen.findByRole('menuitemradio', { name: 'System' })).getAttribute('aria-checked')).toBe(
      'true',
    );

    await user.click(screen.getByRole('menuitemradio', { name: 'Dark' }));
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    await user.click(screen.getByRole('button', { name: 'Change theme' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Light' }));
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(false));
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('restores the saved theme on load', async () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    renderWithProviders(<ThemeToggle />);
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
  });
});
