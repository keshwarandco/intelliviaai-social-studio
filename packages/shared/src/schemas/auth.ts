import { z } from 'zod';
import {
  DataRegionSchema,
  SupportedCurrencySchema,
  TargetCountrySchema,
  WorkspaceRoleSchema,
} from '../constants/markets.js';

export const RegisterSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(120),
  organizationName: z.string().trim().min(1).max(160).optional(),
  workspaceName: z.string().trim().min(1).max(160).optional(),
  country: TargetCountrySchema.default('GB'),
});
export type RegisterInput = z.infer<typeof RegisterSchema>;

export const LoginSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof LoginSchema>;

export const RefreshTokenSchema = z.object({
  refreshToken: z.string().trim().min(16),
});
export type RefreshTokenInput = z.infer<typeof RefreshTokenSchema>;

export const LogoutSchema = z.object({
  refreshToken: z.string().trim().min(16).optional(),
});
export type LogoutInput = z.infer<typeof LogoutSchema>;

export const CreateWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(160),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/, 'Slug may only contain lowercase letters, numbers, and hyphens')
    .min(2)
    .max(80)
    .optional(),
  country: TargetCountrySchema.default('GB'),
  currency: SupportedCurrencySchema.optional(),
  timezone: z.string().trim().min(1).optional(),
});
export type CreateWorkspaceInput = z.infer<typeof CreateWorkspaceSchema>;

export const InviteMemberSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  role: WorkspaceRoleSchema,
});
export type InviteMemberInput = z.infer<typeof InviteMemberSchema>;

export const WorkspaceContextSchema = z.object({
  organizationId: z.string().min(1),
  workspaceId: z.string().min(1),
  userId: z.string().min(1),
  role: WorkspaceRoleSchema,
  dataRegion: DataRegionSchema,
});
export type WorkspaceContext = z.infer<typeof WorkspaceContextSchema>;
