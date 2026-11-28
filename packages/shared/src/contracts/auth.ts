import { z } from 'zod';
import { idSchema, isoDateTimeSchema, paginatedSchema } from './common';
import { roleSchema } from './enums';

export const PASSWORD_MIN_LENGTH = 12;

export const userSchema = z.object({
  id: idSchema,
  name: z.string(),
  email: z.email(),
  role: roleSchema,
  status: z.enum(['active', 'disabled']),
  timezone: z.string(),
  createdAt: isoDateTimeSchema,
  lastLoginAt: isoDateTimeSchema.nullable(),
});
export type User = z.infer<typeof userSchema>;

export const userListSchema = paginatedSchema(userSchema);

export const meResponseSchema = z.object({
  user: userSchema,
  workspace: z.object({ id: idSchema, name: z.string() }),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

export const loginRequestSchema = z.object({
  email: z.email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const registerRequestSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  email: z.email('Enter a valid email address'),
  password: z
    .string()
    .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
    .max(200),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const updateProfileRequestSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  timezone: z.string().trim().min(1, 'Timezone is required').max(64),
});
export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;
