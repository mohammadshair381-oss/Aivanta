import { zodResolver } from '@hookform/resolvers/zod';
import { type UpdateProfileRequest, updateProfileRequestSchema } from '@aivanta/shared';
import { useEffect, useId } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { TextField } from '@/components/common/form-fields';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { TimezoneField } from '@/components/common/time-fields';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { describeError } from '@/lib/api/client';
import { useMe, useUpdateProfile } from '@/lib/api/hooks';

export function ProfilePage() {
  const { data, isPending, error, refetch } = useMe();
  const update = useUpdateProfile();
  const emailId = useId();
  const form = useForm<UpdateProfileRequest>({
    resolver: zodResolver(updateProfileRequestSchema),
    defaultValues: { name: '', timezone: '' },
  });

  useEffect(() => {
    if (data) form.reset({ name: data.user.name, timezone: data.user.timezone });
  }, [data, form]);

  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (isPending) return <PageSkeleton />;

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await update.mutateAsync(values);
      toast.success('Profile updated');
    } catch (err) {
      toast.error(describeError(err));
    }
  });

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>Profile</CardTitle>
        <CardDescription>
          How you appear to other members and which timezone schedules use by default.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} noValidate className="space-y-6">
          <FieldGroup>
            <TextField control={form.control} name="name" label="Name" autoComplete="name" />
            <Field>
              <FieldLabel htmlFor={emailId}>Email</FieldLabel>
              <Input id={emailId} value={data.user.email} readOnly disabled />
              <FieldDescription>Contact an admin to change your email address.</FieldDescription>
            </Field>
            <TimezoneField
              control={form.control}
              name="timezone"
              label="Timezone"
              description="Search by city, for example Karachi or Berlin"
            />
          </FieldGroup>
          <Button type="submit" disabled={update.isPending}>
            {update.isPending ? 'Saving…' : 'Save profile'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export { ProfilePage as Component };
