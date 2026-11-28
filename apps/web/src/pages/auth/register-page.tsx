import { zodResolver } from '@hookform/resolvers/zod';
import { PASSWORD_MIN_LENGTH, registerRequestSchema } from '@triggerx/shared';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router';
import { z } from 'zod';
import { TextField } from '@/components/common/form-fields';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { describeError } from '@/lib/api/client';
import { useRegister } from '@/lib/api/hooks';

export const registerFormSchema = registerRequestSchema
  .extend({ confirmPassword: z.string() })
  .refine((v) => v.password === v.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });
type RegisterForm = z.infer<typeof registerFormSchema>;

export function RegisterPage() {
  useDocumentTitle('Create account');
  const register = useRegister();
  const navigate = useNavigate();
  const form = useForm<RegisterForm>({
    resolver: zodResolver(registerFormSchema),
    defaultValues: { name: '', email: '', password: '', confirmPassword: '' },
  });

  const onSubmit = form.handleSubmit(async ({ confirmPassword: _confirm, ...values }) => {
    try {
      await register.mutateAsync(values);
      navigate('/');
    } catch {
      // The error is shown below the form.
    }
  });

  return (
    <Card>
      <CardHeader>
        <h1 className="sr-only">Create a TriggerX account</h1>
        <CardTitle className="text-xl">Create an account</CardTitle>
        <CardDescription>The first account becomes the workspace admin.</CardDescription>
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
            {register.isPending ? 'Creating account…' : 'Create account'}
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
