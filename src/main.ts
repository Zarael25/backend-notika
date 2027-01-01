import 'reflect-metadata';
import { configureApi } from './common/api';
import { DatabaseService } from './database/database.service';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import {configureVerifiedAndroid} from './modules/notifications/push';

export async function createApp() {
  const app = await NestFactory.create(AppModule);
  configureApi(app);
  return app;
}

async function bootstrap() {
  const app = await createApp();
  try {
    process.loadEnvFile();
    app.get(DatabaseService).configure(process.env);
    configureVerifiedAndroid(app.get(DatabaseService).models);
    app.enableShutdownHooks();
  } catch {
    await app.close();
    throw new Error('Invalid development configuration');
  }
  await app.listen(4000, '127.0.0.1');
  console.log('Notika API: http://127.0.0.1:4000/api/v1/health');
}

if (require.main === module) {
  bootstrap().catch((error: NodeJS.ErrnoException) => {
    console.error('No se pudo iniciar Notika API:', error.code ?? 'STARTUP_ERROR');
    process.exitCode = 1;
  });
}

