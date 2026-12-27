import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsMongoId, IsOptional } from 'class-validator';
import { Credential } from '../auth/transport';
import { AcademicService } from './academic.service';

class PeriodSelection {
  @ApiPropertyOptional({ description: 'ID de un trimestre disponible. Por defecto se usa el vigente.' })
  @IsOptional() @IsMongoId() periodId?: string;
}

const id = (n: number) => String(n).padStart(24, '0');
const example = {
  institution: { id: id(1), name: 'Colegio Ejemplo', timeZone: 'America/La_Paz' },
  academicYear: 2026, currentPeriodId: id(3), selectedPeriodId: id(3),
  periods: [1, 2, 3].map(ordinal => ({ id: id(ordinal + 1), ordinal, available: ordinal <= 2 })),
  enrollments: [{
    enrollmentId: id(5),
    course: { id: id(6), level: 'secondary', grade: 3, section: 'A', shift: 'morning' },
    classes: [{
      classEnrollmentId: id(7), classId: id(8), specialtyBlockCode: 'TECH-3',
      subject: { id: id(9), name: 'Sistemas Informáticos', color: '#2563EB' },
      categories: [
        { id: id(10), code: 'practice', name: 'Prácticas', maxPoints: 40, averageVisible: false },
        { id: id(11), code: 'exam', name: 'Exámenes', maxPoints: 45, averageVisible: false },
      ],
    }],
  }],
};

@ApiTags('Contexto académico')
@ApiBearerAuth()
@Controller('academic')
export class AcademicController {
  constructor(private readonly academic: AcademicService) {}

  @Get('context') @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Consultar el contexto del estudiante autenticado',
    description: 'Devuelve institución, gestión, trimestres, cursos, matrículas por materia y categorías del trimestre elegido. No incluye notas.' })
  @ApiResponse({ status: 200, schema: { type: 'object', example }, description: 'Contexto propio. Las listas de matrículas o clases pueden estar vacías.' })
  @ApiResponse({ status: 400, description: 'Parámetro inválido.' })
  @ApiResponse({ status: 401, description: 'Sesión inválida o vencida.' })
  @ApiResponse({ status: 403, description: 'Canal o trimestre no autorizado.' })
  @ApiResponse({ status: 409, description: 'Configuración académica inconsistente.' })
  context(@Credential() token: string, @Query() selection: PeriodSelection) {
    return this.academic.context(token, selection.periodId);
  }
}
