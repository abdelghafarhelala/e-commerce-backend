import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AttributesModule } from '../attributes/attributes.module';
import { AuthModule } from '../auth/auth.module';
import {
  ChildrenController,
  StoreSizesController,
} from './children.controller';
import { ChildrenService } from './children.service';
import { Child, ChildSchema } from './schemas/child.schema';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Child.name, schema: ChildSchema }]),
    AuthModule,
    AttributesModule,
  ],
  controllers: [ChildrenController, StoreSizesController],
  providers: [ChildrenService],
})
export class ChildrenModule {}
