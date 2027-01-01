import { InboxModule } from './modules/notifications/inbox.module';
import { ClassroomModule } from './modules/classroom/classroom';
import { ClassesModule } from './modules/classes/classes.module';
import { SubjectsModule } from './modules/subjects/subjects.module';
import { EnrollmentsModule } from './modules/enrollments/enrollments.module';
import { StudentsModule } from './modules/students/students.module';
import { TeachersModule } from './modules/teachers/teachers.module';
import { CoursesModule } from './modules/courses/courses.module';
import { PeriodsModule } from './modules/periods/periods.module';
import { InstitutionsModule } from './modules/institutions/institutions.module';
import { GradesModule } from './modules/grades/grades.module';
import { Module } from '@nestjs/common';
import { HealthModule } from './modules/health/health.module';

import { AuthModule } from './modules/auth/auth.module';

import { AccessModule } from './modules/access/access.module';

import { AcademicModule } from './modules/academic/academic.module';

@Module({ imports: [InboxModule, ClassroomModule, EnrollmentsModule, StudentsModule, ClassesModule, SubjectsModule, TeachersModule, CoursesModule, PeriodsModule, InstitutionsModule, GradesModule, AcademicModule, HealthModule, AuthModule, AccessModule] })
export class AppModule {}
