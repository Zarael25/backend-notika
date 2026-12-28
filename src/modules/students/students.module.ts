import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuthModule } from '../auth/auth.module';
import { StudentsController } from './students.controller';
import { StudentsService } from './students.service';

@Module({ imports:[DatabaseModule,AuthModule], controllers:[StudentsController], providers:[StudentsService] })
export class StudentsModule {}
