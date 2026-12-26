import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuthModule } from '../auth/auth.module';
import { AcademicController } from './academic.controller';
import { AcademicService } from './academic.service';

@Module({
  imports: [DatabaseModule, AuthModule], controllers: [AcademicController],
  providers: [AcademicService], exports: [AcademicService],
})
export class AcademicModule {}
