import { zodResolver } from '@hookform/resolvers/zod';
import { type LoginRequest, loginRequestSchema } from '@triggerx/shared';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router';
import { TextField } from '@/components/common/form-fields';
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
  const form = useForm<LoginRequest>({
    resolver: zodResolver(loginRequestSchema),
    defaultValues: { email: '', password: '' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await login.mutateAsync(values);
      navigate('/');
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
