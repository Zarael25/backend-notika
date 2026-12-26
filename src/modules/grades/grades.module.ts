import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AcademicModule } from '../academic/academic.module';
import { AuthModule } from '../auth/auth.module';
import { GradesController } from './grades.controller';
import { GradesService } from './grades.service';

@Module({
  imports: [DatabaseModule, AcademicModule, AuthModule],
  controllers: [GradesController],
  providers: [GradesService],
})
export class GradesModule {}
