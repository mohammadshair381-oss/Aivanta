import { zodResolver } from '@hookform/resolvers/zod';
import { type LoginRequest, loginRequestSchema } from '@triggerx/shared';
import { InfoIcon } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { TextField } from '@/components/common/form-fields';
import { safeReturnTo } from '@/components/layout/require-auth';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { describeError } from '@/lib/api/client';
import { useLogin } from '@/lib/api/hooks';

export function LoginPage() {
  useDocumentTitle('Sign in');
  const login = useLogin();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const expired = params.get('expired') === '1';
  const returnTo = safeReturnTo(params.get('returnTo')) ?? '/';
  const form = useForm<LoginRequest>({
    resolver: zodResolver(loginRequestSchema),
    defaultValues: { email: '', password: '' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await login.mutateAsync(values);
      navigate(returnTo, { replace: true });
    } catch {
      // The error is shown below the form.
    }
  });

  return (
    <Card>
      <CardHeader>
        <h1 className="sr-only">Sign in to TriggerX</h1>
        <CardTitle className="text-xl">Sign in</CardTitle>
        <CardDescription>Welcome back to TriggerX.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} noValidate className="space-y-6">
          {expired && !login.error ? (
            <p role="status" className="flex items-start gap-2 rounded-md border bg-muted/50 p-3 text-sm">
              <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              Your session has ended. Sign in again to continue.
            </p>
          ) : null}
          <FieldGroup>
            <TextField control={form.control} name="email" label="Email" type="email" autoComplete="email" />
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
      </CardContent>
    </Card>
  );
}

export { LoginPage as Component };
