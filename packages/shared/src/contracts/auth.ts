import { z } from 'zod';
import { idSchema, isoDateTimeSchema, paginatedSchema } from './common';
import { roleSchema } from './enums';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 200;

/** True when `value` is an IANA timezone the runtime knows (e.g. "Europe/Berlin"). */
export function isValidTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH, `Password must be at most ${PASSWORD_MAX_LENGTH} characters`);

const nameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(100, 'Name must be at most 100 characters');
const emailSchema = z
  .email('Enter a valid email address')
  .max(254)
  .transform((v) => v.trim().toLowerCase());
const timezoneSchema = z
  .string()
  .trim()
  .min(1, { error: 'Timezone is required', abort: true })
  .max(64)
  .refine(isValidTimezone, 'Enter a valid IANA timezone, e.g. Europe/Berlin');

export const userStatusSchema = z.enum(['active', 'disabled']);

export const userSchema = z.object({
  id: idSchema,
  name: z.string(),
  email: z.email(),
  role: roleSchema,
  status: userStatusSchema,
  timezone: z.string(),
  createdAt: isoDateTimeSchema,
  lastLoginAt: isoDateTimeSchema.nullable(),
});
export type User = z.infer<typeof userSchema>;

export const userListSchema = paginatedSchema(userSchema);

export const meResponseSchema = z.object({
  user: userSchema,
  workspace: z.object({ id: idSchema, name: z.string() }),
  /** Send back as the X-CSRF-Token header on every state-changing request. */
  csrfToken: z.string().min(16),
  /** Two-factor sign-in (P11-07). */
  security: z.object({
    /** Password accepted; the code from the authenticator app is still needed. */
    mfaPending: z.boolean(),
    twoFactorEnabled: z.boolean(),
    /** The workspace requires 2FA and this account must set it up before anything else. */
    twoFactorSetupRequired: z.boolean(),
  }),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

export const CSRF_HEADER = 'x-csrf-token';

export const registrationStatusSchema = z.object({
  /** True when nobody has signed up yet: the next account becomes the workspace admin. */
  bootstrap: z.boolean(),
  /** True when new accounts can be created from the sign-up page. */
  open: z.boolean(),
});
export type RegistrationStatus = z.infer<typeof registrationStatusSchema>;

export const loginRequestSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required').max(PASSWORD_MAX_LENGTH),
});
export type LoginRequest = z.input<typeof loginRequestSchema>;

export const registerRequestSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  password: passwordSchema,
});
export type RegisterRequest = z.input<typeof registerRequestSchema>;

export const updateProfileRequestSchema = z.object({ name: nameSchema, timezone: timezoneSchema });
export type UpdateProfileRequest = z.input<typeof updateProfileRequestSchema>;

export const changePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password').max(PASSWORD_MAX_LENGTH),
  newPassword: passwordSchema,
});
export type ChangePasswordRequest = z.input<typeof changePasswordRequestSchema>;

// --- user management (admins) -------------------------------------------------------------

export const createUserRequestSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  role: roleSchema,
  /** Initial password; the member should change it after signing in. */
  password: passwordSchema,
});
export type CreateUserRequest = z.input<typeof createUserRequestSchema>;

export const updateUserRequestSchema = z
  .object({ name: nameSchema.optional(), role: roleSchema.optional(), status: userStatusSchema.optional() })
  .refine((v) => v.name !== undefined || v.role !== undefined || v.status !== undefined, {
    message: 'Provide at least one field to update',
  });
export type UpdateUserRequest = z.input<typeof updateUserRequestSchema>;

export const resetPasswordRequestSchema = z.object({ password: passwordSchema });
export type ResetPasswordRequest = z.input<typeof resetPasswordRequestSchema>;

export const workspaceSettingsSchema = z.object({
  registrationOpen: z.boolean(),
  /** Allow OpenAI-compatible connections to private/loopback addresses (e.g. a local Ollama). */
  allowPrivateNetworkProviders: z.boolean(),
});
export type WorkspaceSettings = z.infer<typeof workspaceSettingsSchema>;
export const updateWorkspaceSettingsSchema = workspaceSettingsSchema.partial();
