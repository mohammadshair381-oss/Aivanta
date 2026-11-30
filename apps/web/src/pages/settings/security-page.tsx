import { zodResolver } from '@hookform/resolvers/zod';
import { PASSWORD_MIN_LENGTH, changePasswordRequestSchema } from '@triggerx/shared';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { TextField } from '@/components/common/form-fields';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { ApiRequestError, describeError } from '@/lib/api/client';
import { useChangePassword } from '@/lib/api/hooks';
import { SessionsCard } from './security/sessions-card';
import { TwoFactorCard } from './security/two-factor-card';

export const changePasswordSchema = changePasswordRequestSchema
  .extend({ confirmPassword: z.string() })
  .refine((v) => v.newPassword === v.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  })
  .refine((v) => v.newPassword !== v.currentPassword, {
    path: ['newPassword'],
    message: 'Choose a different password',
  });
type ChangePassword = z.input<typeof changePasswordSchema>;

function PasswordCard() {
  const changePassword = useChangePassword();
  const form = useForm<ChangePassword>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });

  const onSubmit = form.handleSubmit(async ({ confirmPassword: _confirm, ...values }) => {
    try {
      await changePassword.mutateAsync(values);
      toast.success('Password changed. Your other sessions were signed out.');
      form.reset();
    } catch (error) {
      if (
        error instanceof ApiRequestError &&
        error.status === 400 &&
        /current password/i.test(error.message)
      ) {
        form.setError('currentPassword', { message: error.message });
      } else {
        toast.error(describeError(error));
      }
    }
  });

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>Password</CardTitle>
        <CardDescription>
          Use a long, unique password. Changing it signs out your other sessions.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} noValidate className="space-y-6">
          <FieldGroup>
            <TextField
              control={form.control}
              name="currentPassword"
              label="Current password"
              type="password"
              autoComplete="current-password"
            />
            <TextField
              control={form.control}
              name="newPassword"
              label="New password"
              type="password"
              autoComplete="new-password"
              description={`At least ${PASSWORD_MIN_LENGTH} characters.`}
            />
            <TextField
              control={form.control}
              name="confirmPassword"
              label="Confirm new password"
              type="password"
              autoComplete="new-password"
            />
          </FieldGroup>
          <Button type="submit" disabled={changePassword.isPending}>
            {changePassword.isPending ? 'Saving…' : 'Change password'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

/** Settings → Security: password, two-factor sign-in (P11-07) and your sessions. */
export function SecurityPage() {
  return (
    <div className="space-y-6">
      <TwoFactorCard />
      <SessionsCard />
      <PasswordCard />
    </div>
  );
}

export { SecurityPage as Component };
