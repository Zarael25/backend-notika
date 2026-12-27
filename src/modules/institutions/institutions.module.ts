import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuthModule } from '../auth/auth.module';
import { InstitutionsController } from './institutions.controller';
import { InstitutionsService } from './institutions.service';

@Module({ imports:[DatabaseModule,AuthModule], providers:[InstitutionsService], controllers:[InstitutionsController] })
export class InstitutionsModule {}
