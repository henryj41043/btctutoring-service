import { Module } from '@nestjs/common';
import { ContactsService } from './contacts.service';
import { ContactsController } from './contacts.controller';
import { GuardiansController } from './guardians.controller';
import { GuardiansService } from './guardians.service';
import { DynamodbModule } from '../dynamodb/dynamodb.module';

@Module({
  imports: [DynamodbModule.forRoot()],
  controllers: [ContactsController, GuardiansController],
  providers: [ContactsService, GuardiansService],
  exports: [ContactsService],
})
export class ContactsModule {}
