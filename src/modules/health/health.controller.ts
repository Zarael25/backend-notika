import { Controller, Get, Query } from '@nestjs/common';
import { ApiBadRequestResponse, ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { ReadinessUnavailable } from '../../common/api';
import { DatabaseService } from '../../database/database.service';

// Both endpoints intentionally reject all query parameters.
class HealthQuery {}

@ApiTags('Estado')
@ApiBadRequestResponse({ description: 'La consulta no admite parámetros.', schema: {
  type: 'object', required: ['statusCode', 'code', 'message'],
  properties: {
    statusCode: { type: 'integer', example: 400 },
    code: { type: 'string', example: 'BAD_REQUEST' },
    message: { type: 'string', example: 'Revisa los datos enviados.' },
  },
}})
@Controller('health')
export class HealthController {
  constructor(private readonly database: DatabaseService) {}

  @Get()
  @ApiOperation({ summary: 'Comprobar el proceso de la API' })
  @ApiOkResponse({ schema: { type: 'object', required: ['status', 'service', 'version'], properties: {
    status: { type: 'string', example: 'ok' },
    service: { type: 'string', example: 'Notika API' },
    version: { type: 'string', example: '1.0.0' },
  } } })
  check(@Query() _query: HealthQuery) {
    return { status: 'ok', service: 'Notika API', version: '1.0.0' };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Comprobar la disponibilidad de MongoDB' })
  @ApiOkResponse({ schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', example: 'ok' } } } })
  @ApiServiceUnavailableResponse({ schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', example: 'unavailable' } } } })
  async readiness(@Query() _query: HealthQuery) {
    if (!(await this.database.ready())) throw new ReadinessUnavailable();
    return { status: 'ok' };
  }
}
