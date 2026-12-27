import { PeriodsModule } from './modules/periods/periods.module';
import { InstitutionsModule } from './modules/institutions/institutions.module';
import { GradesModule } from './modules/grades/grades.module';
import { Module } from '@nestjs/common';
import { HealthModule } from './modules/health/health.module';

import { AuthModule } from './modules/auth/auth.module';

import { AccessModule } from './modules/access/access.module';

import { AcademicModule } from './modules/academic/academic.module';

@Module({ imports: [PeriodsModule, InstitutionsModule, GradesModule, AcademicModule, HealthModule, AuthModule, AccessModule] })
export class AppModule {}

