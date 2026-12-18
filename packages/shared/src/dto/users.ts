import { z } from 'zod';
import type { RoleCode } from '../enums';
import { ACCOUNT_ROLES } from '../roles';

const password = z.string().min(8, 'Use at least 8 characters').max(200);

/** POST /users (Admin). The password is a temporary one the person gets from the Admin. */
export const CreateUserDto = z.object({
  email: z.string().trim().toLowerCase().email(),
  /** Printed as "Prepared by" on the files the person downloads. Blank clears it. */
  name: z
    .string()
    .trim()
    .max(120)
    .nullish()
    .transform((s) => s || null),
  password,
  /** Admin, Finance or Sales Support only (ACCOUNT_ROLES). An account isn't linked to a person. */
  /** One role per account (the role dropdown). Each opens everything the next one does: Admin > Finance > Sales Support. */
  roles: z
    .array(z.enum(ACCOUNT_ROLES, { errorMap: () => ({ message: 'An account can only be Admin, Finance or Sales Support' }) }))
    .min(1, 'Pick a role')
    .max(1, 'An account has one role'),
  isActive: z.boolean().default(true),
});
export type CreateUserDto = z.infer<typeof CreateUserDto>;

/** PUT /users/:id (Admin). The password changes only through POST /users/:id/password. */
export const UpdateUserDto = CreateUserDto.omit({ password: true });
export type UpdateUserDto = z.infer<typeof UpdateUserDto>;

/** POST /users/:id/password (Admin). */
export const ResetPasswordDto = z.object({ password });
export type ResetPasswordDto = z.infer<typeof ResetPasswordDto>;

/** A sign-in account. Never carries the password hash. */
export interface UserView {
  id: string;
  email: string;
  /** The name the Admin gave the account (null: none yet). */
  name: string | null;
  roles: RoleCode[];
  personId: string | null;
  personCode: string | null;
  personName: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}
