import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsMongoId, IsOptional } from 'class-validator';
import { Credential } from '../auth/transport';
import { GradesService } from './grades.service';

class GradeSelection {
  @ApiProperty({ description: 'Matrícula propia obtenida en academic/context → enrollments → classes → classEnrollmentId.' })
  @IsMongoId() classEnrollmentId!: string;

  @ApiPropertyOptional({ description: 'ID de un trimestre habilitado. Por defecto se consulta el vigente.' })
  @IsOptional() @IsMongoId() periodId?: string;
}

@ApiTags('Calificaciones del estudiante')
@ApiBearerAuth()
@Controller('grades')
export class GradesController {
  constructor(private readonly grades: GradesService) {}

  @Get() @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Consultar mis calificaciones publicadas por materia y trimestre',
    description: 'Solo para estudiantes. Cada categoría contiene las actividades publicadas. El promedio se omite si está oculto o no hay una publicación vigente. Un trimestre sin notas devuelve listas vacías.' })
  @ApiResponse({ status: 200, description: 'Ejemplo de una matrícula con una sola actividad publicada.',
    schema: { type: 'object', example: {
      classEnrollmentId: '000000000000000000000010', periodId: '00000000000000000000000d',
      categories: [
        { code: 'practice', maxPoints: 40, average: 36, activities: [{
          id: '000000000000000000000011', code: 'P1', title: 'Diseño de un afiche',
          score: 36, maxScore: 40, result: 'graded', publishedAt: '2026-10-20T19:09:00.000Z',
        }] },
        { code: 'exam', maxPoints: 45, activities: [] },
      ],
    } } })
  @ApiResponse({ status: 400, description: 'Matrícula ausente o parámetro inválido.' })
  @ApiResponse({ status: 401, description: 'Sesión inválida o vencida.' })
  @ApiResponse({ status: 403, description: 'Canal, matrícula o trimestre no autorizado.' })
  @ApiResponse({ status: 409, description: 'Configuración académica inconsistente.' })
  list(@Credential() header: string, @Query() input: GradeSelection) {
    return this.grades.list(header, input.classEnrollmentId, input.periodId);
  }
}
