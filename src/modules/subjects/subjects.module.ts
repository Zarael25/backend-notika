import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuthModule } from '../auth/auth.module';
import { BlocksController } from './blocks.controller';
import { SubjectsController } from './subjects.controller';
import { SubjectsService } from './subjects.service';

@Module({ imports:[DatabaseModule,AuthModule], controllers:[SubjectsController, BlocksController], providers:[SubjectsService] })
export class SubjectsModule {}
