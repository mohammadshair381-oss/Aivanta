// Admin bootstrap (P12-04): create the default workspace and its first admin from the command line,
// for deployments where nobody should open the sign-up page first. Idempotent: when any user
// exists it changes nothing and exits successfully.
//
//   BOOTSTRAP_ADMIN_EMAIL=… BOOTSTRAP_ADMIN_NAME=… pnpm admin:bootstrap   (password on stdin)
//   or set BOOTSTRAP_ADMIN_PASSWORD (avoid: it ends up in shell history and process lists).
import { PASSWORD_MIN_LENGTH, isValidTimezone } from '@triggerx/shared';
import type { Repositories } from '@triggerx/db';
import { z } from 'zod';
import type { PasswordHasher } from './modules/auth/passwords';

export const bootstrapInputSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('must be an email address')),
  name: z.string().trim().min(1, 'is required').max(100),
  password: z
    .string()
    .min(PASSWORD_MIN_LENGTH, `must be at least ${PASSWORD_MIN_LENGTH} characters`)
    .max(256),
  workspaceName: z.string().trim().min(1).max(100).default('My workspace'),
  timezone: z
    .string()
    .refine(isValidTimezone, 'must be an IANA timezone such as Europe/Berlin')
    .default('UTC'),
});
export type BootstrapInput = z.input<typeof bootstrapInputSchema>;

export type BootstrapResult =
  { created: true; workspaceId: string; userId: string; email: string } | { created: false; users: number };

export async function bootstrapAdmin(
  repos: Repositories,
  passwords: PasswordHasher,
  input: BootstrapInput,
): Promise<BootstrapResult> {
  const parsed = bootstrapInputSchema.parse(input);
  const users = await repos.identity.countUsers();
  if (users > 0) return { created: false, users };
  const { workspace, user } = await repos.identity.bootstrapWorkspace({
    workspaceName: parsed.workspaceName,
    user: {
      email: parsed.email,
      name: parsed.name,
      passwordHash: await passwords.hash(parsed.password),
      timezone: parsed.timezone,
    },
  });
  const workspaceId = workspace._id.toString();
  await repos.audit.record(
    { workspaceId },
    {
      actorUserId: user._id,
      action: 'workspace.bootstrap',
      outcome: 'success',
      targetType: 'workspace',
      targetId: workspaceId,
      ip: null,
      userAgent: 'triggerx admin:bootstrap',
      metadata: { via: 'cli' },
    },
  );
  return { created: true, workspaceId, userId: user._id.toString(), email: user.email };
}
