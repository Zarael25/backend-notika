import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuthModule } from '../auth/auth.module';
import { CoursesController } from './courses.controller';
import { CoursesService } from './courses.service';

@Module({ imports:[DatabaseModule,AuthModule], controllers:[CoursesController], providers:[CoursesService] })
export class CoursesModule {}

