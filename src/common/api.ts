import {
  ArgumentsHost, ConflictException, Catch, ExceptionFilter, HttpException, INestApplication,
  ServiceUnavailableException, ValidationPipe,
} from '@nestjs/common';
import { origins, cookieName } from '../modules/auth/transport';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

const errors: Record<number, [string, string]> = {
  400: ['BAD_REQUEST', 'Revisa los datos enviados.'],
  401: ['UNAUTHORIZED', 'Inicia sesión para continuar.'],
  403: ['FORBIDDEN', 'No tienes permiso para esta operación.'],
  404: ['NOT_FOUND', 'Recurso no encontrado.'],
  409: ['CONFLICT', 'El registro cambió. Actualiza los datos.'],
  413: ['PAYLOAD_TOO_LARGE', 'La solicitud supera el tamaño permitido.'],
  429: ['TOO_MANY_REQUESTS', 'Inténtalo más tarde.'],
  500: ['INTERNAL_ERROR', 'Error interno del servidor.'],
  503: ['UNAVAILABLE', 'Servicio no disponible.'],
};

export class ActivityConflict extends ConflictException {
  constructor(readonly reason:'aboveMaximum'|'differentCourse'|'duplicateCode') { super(reason); }
}

export class ReadinessUnavailable extends ServiceUnavailableException {}

@Catch()
class ApiExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse();
    if (error instanceof ReadinessUnavailable) {
      return response.status(503).json({ status: 'unavailable' });
    }
    if(error instanceof ActivityConflict) return response.status(409).json({statusCode:409,code:error.reason});
    if(error instanceof ConflictException){
      const body=error.getResponse();
      if(typeof body==='object' && 'code' in body && (body.code==='staleSync' || body.code==='uncertainSync' ||
        body.code==='staleNotice' || body.code==='noticeRequestConflict'))
        return response.status(409).json({statusCode:409,code:body.code});
    }
    const statusCode = error instanceof HttpException ? error.getStatus() : 500;
    const [code, message] = errors[statusCode] ?? ['REQUEST_ERROR', 'No se pudo completar la solicitud.'];
    return response.status(statusCode).json({ statusCode, code, message });
  }
}

export function configureApi(app: INestApplication) {
  app.enableCors({origin:origins,credentials:true,methods:['GET','POST','PUT','PATCH','DELETE'],
    allowedHeaders:['Content-Type','Authorization','X-Notika-Client']});
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    validationError: { target: false, value: false },
    disableErrorMessages: true,
  }));
  app.useGlobalFilters(new ApiExceptionFilter());

  if (process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production') return;
  const config = new DocumentBuilder()
    .setTitle('Notika API').addBearerAuth().addCookieAuth(cookieName, {type:'apiKey',in:'cookie'}, 'web')
    .setDescription('Web: usar 127.0.0.1, sin Bearer. Swagger envía X-Notika-Client: web. Móvil: Authorize con el accessToken.')
    .setVersion('1.0.0')
    .build();
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, config), {
    jsonDocumentUrl: 'api/docs.json',
    raw: ['json'],
    swaggerOptions: { validatorUrl: null, withCredentials: true,
      requestInterceptor: (req: {headers:Record<string,string>}) => {
        req.headers['X-Notika-Client'] = 'web';
        return req;
      },
    },
  });
}
