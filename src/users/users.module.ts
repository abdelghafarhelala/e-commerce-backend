import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { Session, SessionSchema } from '../auth/schemas/session.schema';
import { Order, OrderSchema } from '../orders/schemas/order.schema';
import { AdminUsersController } from './admin-users.controller';
import { AdminUsersService } from './admin-users.service';
import { User, UserSchema } from './schemas/user.schema';
import { MeController } from './me.controller';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      // Changing a password ends the user's sessions (Phase 8, Step 4).
      { name: Session.name, schema: SessionSchema },
      // How much each one bought, in the dashboard's list.
      { name: Order.name, schema: OrderSchema },
    ]),
    forwardRef(() => AuthModule),
  ],
  // MeController FIRST: /users/me must not be taken for /users/:id.
  controllers: [MeController, UsersController, AdminUsersController],
  providers: [UsersService, AdminUsersService],
  exports: [UsersService],
})
export class UsersModule {}
