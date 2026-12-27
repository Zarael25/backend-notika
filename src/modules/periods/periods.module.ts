import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuthModule } from '../auth/auth.module';
import { PeriodsController } from './periods.controller';
import { PeriodsService } from './periods.service';

@Module({ imports:[DatabaseModule,AuthModule], controllers:[PeriodsController], providers:[PeriodsService] })
export class PeriodsModule {}
