import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuthModule } from '../auth/auth.module';
import { TeachersController } from './teachers.controller';
import { TeachersService } from './teachers.service';

@Module({ imports:[DatabaseModule,AuthModule], controllers:[TeachersController], providers:[TeachersService] })
export class TeachersModule {}
