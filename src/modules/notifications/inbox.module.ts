import { DeviceController, DeviceService } from './devices';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AcademicModule } from '../academic/academic.module';
import { AuthModule } from '../auth/auth.module';
import { InboxController } from './inbox.controller';
import { InboxService } from './inbox.service';

@Module({
  imports:[DatabaseModule,AcademicModule,AuthModule],
  controllers:[InboxController,DeviceController],
  providers:[InboxService,DeviceService],
})
export class InboxModule {}
