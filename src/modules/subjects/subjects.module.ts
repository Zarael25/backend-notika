import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuthModule } from '../auth/auth.module';
import { SubjectsController } from './subjects.controller';
import { SubjectsService } from './subjects.service';

@Module({ imports:[DatabaseModule,AuthModule], controllers:[SubjectsController], providers:[SubjectsService] })
export class SubjectsModule {}
