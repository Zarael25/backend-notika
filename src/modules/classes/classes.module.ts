import {DailyController} from '../reviews/daily';
import { ClassroomModule } from '../classroom/classroom';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuthModule } from '../auth/auth.module';
import { ClassesController } from './classes.controller';
import { ClassesService } from './classes.service';

@Module({ imports:[ClassroomModule,DatabaseModule,AuthModule], controllers:[ClassesController,DailyController], providers:[ClassesService] })
export class ClassesModule {}
