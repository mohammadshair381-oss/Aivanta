import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '@/test/render';
import { LoginPage } from './login-page';
import { registerFormSchema } from './register-page';

function renderLogin() {
  return renderRoutes(
    [
      { path: '/login', element: <LoginPage /> },
      { path: '/', element: <p>Dashboard home</p> },
    ],
    '/login',
  );
}

describe('LoginPage form validation', () => {
  it('shows field errors and does not submit invalid input', async () => {
    const user = userEvent.setup();
    renderLogin();
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Enter a valid email address')).toBeTruthy();
    expect(screen.getByText('Password is required')).toBeTruthy();
    expect(screen.getByLabelText('Email').getAttribute('aria-invalid')).toBe('true');
  });

  it('shows the API error for wrong credentials', async () => {
    const user = userEvent.setup();
    renderLogin();
    await user.type(screen.getByLabelText('Email'), 'nobody@example.com');
    await user.type(screen.getByLabelText('Password'), 'whatever-password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Invalid email or password');
  });

  it('signs in and navigates to the dashboard', async () => {
    const user = userEvent.setup();
    const { router } = renderLogin();
    await user.type(screen.getByLabelText('Email'), 'eli@example.com');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Dashboard home')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/');
  });
});

describe('registerFormSchema', () => {
  it('requires a 12+ character password that matches its confirmation', () => {
    const base = { name: 'Avery', email: 'avery@example.com' };
    expect(
      registerFormSchema.safeParse({ ...base, password: 'short', confirmPassword: 'short' }).success,
    ).toBe(false);
    const mismatch = registerFormSchema.safeParse({
      ...base,
      password: 'a-long-password',
      confirmPassword: 'different-one!',
    });
    expect(mismatch.success).toBe(false);
    expect(mismatch.error?.issues[0]?.path).toEqual(['confirmPassword']);
    expect(
      registerFormSchema.safeParse({
        ...base,
        password: 'a-long-password',
        confirmPassword: 'a-long-password',
      }).success,
    ).toBe(true);
  });
});
