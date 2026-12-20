import { PartialType, PickType } from '@nestjs/mapped-types';
import { CreateUserDto } from './create-user.dto';

/**
 * PATCH /users/me: what a user may change about THEMSELVES. Its own small
 * DTO on purpose (Phase 8, Step 5): never UpdateUserDto, which has role,
 * email and password. With `whitelist: true`, anything else is dropped.
 * (Email and password changes need a proof: later, their own endpoints.)
 */
export class UpdateMeDto extends PartialType(
  PickType(CreateUserDto, ['name', 'phone', 'gender'] as const),
) {}
