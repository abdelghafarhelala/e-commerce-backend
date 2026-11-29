import { OmitType } from '@nestjs/swagger';
import { CreateUserDto } from '../../users/dto/create-user.dto';

/**
 * Public sign-up body. `role` is deliberately NOT here: only admins may set
 * roles (via POST /users). With `whitelist: true`, a `role` field sent by the
 * client is stripped before it reaches the service.
 */
export class RegisterDto extends OmitType(CreateUserDto, ['role'] as const) {}
