import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { EmailsModule } from '../emails/emails.module';
import { Order, OrderSchema } from '../orders/schemas/order.schema';
import { OutboxModule } from '../outbox/outbox.module';
import { User, UserSchema } from '../users/schemas/user.schema';
import { EventsProcessor } from './events.processor';

/** The processors of the events and maintenance queues. */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: User.name, schema: UserSchema },
    ]),
    EmailsModule,
    OutboxModule,
  ],
  providers: [EventsProcessor],
})
export class JobsModule {}
