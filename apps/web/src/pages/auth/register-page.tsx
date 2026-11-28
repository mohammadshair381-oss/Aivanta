import { zodResolver } from '@hookform/resolvers/zod';
import { PASSWORD_MIN_LENGTH, registerRequestSchema } from '@triggerx/shared';
import { LockIcon } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router';
import { z } from 'zod';
import { TextField } from '@/components/common/form-fields';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { describeError } from '@/lib/api/client';
import { useRegister, useRegistrationStatus } from '@/lib/api/hooks';

export const registerFormSchema = registerRequestSchema
  .extend({ confirmPassword: z.string() })
  .refine((v) => v.password === v.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });
type RegisterForm = z.input<typeof registerFormSchema>;

export function RegisterPage() {
  useDocumentTitle('Create account');
  const status = useRegistrationStatus();
  const register = useRegister();
  const navigate = useNavigate();
  const form = useForm<RegisterForm>({
    resolver: zodResolver(registerFormSchema),
    defaultValues: { name: '', email: '', password: '', confirmPassword: '' },
  });

  const onSubmit = form.handleSubmit(async ({ confirmPassword: _confirm, ...values }) => {
    try {
      await register.mutateAsync(values);
      navigate('/', { replace: true });
    } catch {
      // The error is shown below the form.
    }
  });

  const heading = <h1 className="sr-only">Create a TriggerX account</h1>;

  if (status.isPending) return <PageSkeleton />;
  if (status.error) {
    return (
      <>
        {heading}
        <ErrorState error={status.error} onRetry={() => void status.refetch()} />
      </>
    );
  }

  if (!status.data.open) {
    return (
      <Card>
        <CardHeader>
          {heading}
          <CardTitle className="flex items-center gap-2 text-xl">
            <LockIcon className="size-5" aria-hidden="true" />
            Registration is closed
          </CardTitle>
          <CardDescription>
            Ask a workspace admin to create an account for you, then sign in with the details they share.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild className="w-full">
            <Link to="/login">Go to sign in</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        {heading}
        <CardTitle className="text-xl">
          {status.data.bootstrap ? 'Set up TriggerX' : 'Create an account'}
        </CardTitle>
        <CardDescription>
          {status.data.bootstrap
            ? 'This first account becomes the workspace admin.'
            : 'New accounts join the workspace as viewers; an admin can change your role.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} noValidate className="space-y-6">
          <FieldGroup>
            <TextField control={form.control} name="name" label="Name" autoComplete="name" />
            <TextField control={form.control} name="email" label="Email" type="email" autoComplete="email" />
            <TextField
              control={form.control}
              name="password"
              label="Password"
              type="password"
              autoComplete="new-password"
              description={`At least ${PASSWORD_MIN_LENGTH} characters.`}
            />
            <TextField
              control={form.control}
              name="confirmPassword"
              label="Confirm password"
              type="password"
              autoComplete="new-password"
            />
          </FieldGroup>
          {register.error ? (
            <p role="alert" className="text-sm text-destructive">
              {describeError(register.error)}
            </p>
          ) : null}
          <Button type="submit" className="w-full" disabled={register.isPending}>
            {register.isPending
              ? 'Creating account…'
              : status.data.bootstrap
                ? 'Create admin account'
                : 'Create account'}
          </Button>
          <p className="text-center text-sm text-muted-foreground">
            Already have an account?{' '}
            <Link to="/login" className="text-foreground underline underline-offset-4">
              Sign in
            </Link>
          </p>
        </form>
      </CardContent>
    </Card>
  );
}

export { RegisterPage as Component };
