import { zodResolver } from '@hookform/resolvers/zod';
import { type LoginRequest, loginRequestSchema } from '@triggerx/shared';
import { InfoIcon } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { TextField } from '@/components/common/form-fields';
import { safeReturnTo } from '@/components/layout/require-auth';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { describeError } from '@/lib/api/client';
import { useLogin, useLogout } from '@/lib/api/hooks';
import { useLoginSecondFactor } from '@/lib/api/security-hooks';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** Second sign-in step (P11-07): a code from the authenticator app or a recovery code. */
function SecondFactorStep({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const verify = useLoginSecondFactor();
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  return (
    <form
      noValidate
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        verify.mutateAsync(code.trim()).then(onDone, () => undefined);
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="login-code">{recovery ? 'Recovery code' : 'Code from your authenticator app'}</Label>
        <Input
          id="login-code"
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode={recovery ? 'text' : 'numeric'}
          autoComplete="one-time-code"
          maxLength={recovery ? 20 : 6}
          className="font-mono tracking-widest"
          aria-invalid={verify.error ? true : undefined}
        />
      </div>
      {verify.error ? (
        <p role="alert" className="text-sm text-destructive">
          {describeError(verify.error)}
        </p>
      ) : null}
      <Button type="submit" className="w-full" disabled={verify.isPending || code.trim().length < 6}>
        {verify.isPending ? 'Checking…' : 'Continue'}
      </Button>
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <button
          type="button"
          className="underline underline-offset-4"
          onClick={() => {
            setRecovery(!recovery);
            setCode('');
          }}
        >
          {recovery ? 'Use the app instead' : 'Use a recovery code'}
        </button>
        <button
          type="button"
          className="text-muted-foreground underline underline-offset-4"
          onClick={onCancel}
        >
          Sign in as someone else
        </button>
      </div>
    </form>
  );
}

export function LoginPage() {
  useDocumentTitle('Sign in');
  const login = useLogin();
  const logout = useLogout();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [needsCode, setNeedsCode] = useState(params.get('step') === 'code');
  const expired = params.get('expired') === '1';
  const returnTo = safeReturnTo(params.get('returnTo')) ?? '/';
  const form = useForm<LoginRequest>({
    resolver: zodResolver(loginRequestSchema),
    defaultValues: { email: '', password: '' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const me = await login.mutateAsync(values);
      if (me.security.mfaPending) setNeedsCode(true);
      else navigate(returnTo, { replace: true });
    } catch {
      // The error is shown below the form.
    }
  });

  return (
    <Card>
      <CardHeader>
        <h1 className="sr-only">Sign in to TriggerX</h1>
        <CardTitle className="text-xl">{needsCode ? 'Two-factor sign-in' : 'Sign in'}</CardTitle>
        <CardDescription>
          {needsCode ? 'Enter the code to finish signing in.' : 'Welcome back to TriggerX.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {needsCode ? (
          <SecondFactorStep
            onDone={() => navigate(returnTo, { replace: true })}
            onCancel={() => {
              logout.mutate();
              setNeedsCode(false);
              setParams({}, { replace: true });
              form.reset();
            }}
          />
        ) : (
          <form onSubmit={onSubmit} noValidate className="space-y-6">
            {expired && !login.error ? (
              <p role="status" className="flex items-start gap-2 rounded-md border bg-muted/50 p-3 text-sm">
                <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                Your session has ended. Sign in again to continue.
              </p>
            ) : null}
            <FieldGroup>
              <TextField
                control={form.control}
                name="email"
                label="Email"
                type="email"
                autoComplete="email"
              />
              <TextField
                control={form.control}
                name="password"
                label="Password"
                type="password"
                autoComplete="current-password"
              />
            </FieldGroup>
            {login.error ? (
              <p role="alert" className="text-sm text-destructive">
                {describeError(login.error)}
              </p>
            ) : null}
            <Button type="submit" className="w-full" disabled={login.isPending}>
              {login.isPending ? 'Signing in…' : 'Sign in'}
            </Button>
            <p className="text-center text-sm text-muted-foreground">
              New here?{' '}
              <Link to="/register" className="text-foreground underline underline-offset-4">
                Create an account
              </Link>
            </p>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

export { LoginPage as Component };
