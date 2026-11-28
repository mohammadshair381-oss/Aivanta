import { zodResolver } from '@hookform/resolvers/zod';
import {
  type CreateUserRequest,
  PASSWORD_MIN_LENGTH,
  type ResetPasswordRequest,
  type User,
  createUserRequestSchema,
  resetPasswordRequestSchema,
  roleSchema,
} from '@triggerx/shared';
import { KeyRoundIcon, UserPlusIcon } from 'lucide-react';
import { useState } from 'react';
import { type FieldValues, type UseFormReturn, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { SelectField, TextField } from '@/components/common/form-fields';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { FieldGroup } from '@/components/ui/field';
import { ApiRequestError, describeError } from '@/lib/api/client';
import { useCreateUser, useResetUserPassword } from '@/lib/api/hooks';

const ROLE_LABELS = { admin: 'Admin', editor: 'Editor', viewer: 'Viewer' } as const;
export const ROLE_OPTIONS = roleSchema.options.map((value) => ({ value, label: ROLE_LABELS[value] }));

/** Show API field errors on the form, or a toast for anything else. */
function applyApiError<T extends FieldValues>(form: UseFormReturn<T>, error: unknown) {
  if (error instanceof ApiRequestError && Array.isArray(error.details)) {
    for (const issue of error.details as { path: string; message: string }[]) {
      form.setError(issue.path.replace(/^body\./, '') as Parameters<typeof form.setError>[0], {
        message: issue.message,
      });
    }
    return;
  }
  toast.error(describeError(error));
}

export function AddMemberDialog() {
  const [open, setOpen] = useState(false);
  const createUser = useCreateUser();
  const form = useForm<CreateUserRequest>({
    resolver: zodResolver(createUserRequestSchema),
    defaultValues: { name: '', email: '', role: 'viewer', password: '' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const user = await createUser.mutateAsync(values);
      toast.success(`Added ${user.name}. Share the initial password with them securely.`);
      form.reset();
      setOpen(false);
    } catch (error) {
      applyApiError(form, error);
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) form.reset();
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <UserPlusIcon aria-hidden="true" />
          Add member
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={onSubmit} noValidate className="space-y-6">
          <DialogHeader>
            <DialogTitle>Add a member</DialogTitle>
            <DialogDescription>
              They can sign in right away and should change the initial password.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <TextField control={form.control} name="name" label="Name" autoComplete="off" />
            <TextField control={form.control} name="email" label="Email" type="email" autoComplete="off" />
            <SelectField control={form.control} name="role" label="Role" options={ROLE_OPTIONS} />
            <TextField
              control={form.control}
              name="password"
              label="Initial password"
              type="password"
              autoComplete="new-password"
              description={`At least ${PASSWORD_MIN_LENGTH} characters.`}
            />
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createUser.isPending}>
              {createUser.isPending ? 'Adding…' : 'Add member'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ResetPasswordDialog({ user }: { user: User }) {
  const [open, setOpen] = useState(false);
  const reset = useResetUserPassword();
  const form = useForm<ResetPasswordRequest>({
    resolver: zodResolver(resetPasswordRequestSchema),
    defaultValues: { password: '' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await reset.mutateAsync({ id: user.id, ...values });
      toast.success(`Password set for ${user.name}. They were signed out everywhere.`);
      form.reset();
      setOpen(false);
    } catch (error) {
      applyApiError(form, error);
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) form.reset();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={`Set a new password for ${user.name}`}>
          <KeyRoundIcon aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={onSubmit} noValidate className="space-y-6">
          <DialogHeader>
            <DialogTitle>Set a new password</DialogTitle>
            <DialogDescription>{user.name} will be signed out of every session.</DialogDescription>
          </DialogHeader>
          <TextField
            control={form.control}
            name="password"
            label="New password"
            type="password"
            autoComplete="new-password"
            description={`At least ${PASSWORD_MIN_LENGTH} characters.`}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={reset.isPending}>
              {reset.isPending ? 'Saving…' : 'Set password'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
