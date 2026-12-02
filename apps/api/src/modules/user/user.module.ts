import { Module } from '@nestjs/common';
import { AuthModule } from '../../common/auth';
import { LedgerModule } from '../../common/ledger';
import { ProvidersModule } from '../../providers/providers.module';
import { ContactService } from './contact.service';
import { ImService } from './im.service';
import { SocialLists } from './social-lists';
import { ImController, SocialListsController, UserController } from './user.controller';
import { UserService } from './user.service';

@Module({
  imports: [AuthModule, LedgerModule, ProvidersModule],
  providers: [UserService, ContactService, SocialLists, ImService],
  controllers: [UserController, SocialListsController, ImController],
})
export class UserModule {}
