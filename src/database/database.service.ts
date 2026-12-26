import { registerModels } from './models';
import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { createConnection, Connection, ClientSession } from 'mongoose';

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  private readonly connection: Connection = createConnection();
  readonly models = registerModels(this.connection);
  private opening?: Promise<void>;
  private initialized = false;
  private uri?: string;

  configure(env: NodeJS.ProcessEnv) {
    const { isDevelopmentTarget } = require('../../scripts/check-dev.mjs') as {
      isDevelopmentTarget: (env: NodeJS.ProcessEnv) => boolean;
    };
    if (!isDevelopmentTarget(env)) throw new Error('Invalid development configuration');
    this.uri = env.MONGODB_URI;
    this.connection.on('error', () => console.warn('Database connection unavailable'));
    void this.ready();
  }

  private async connect() {
    if (!this.uri) return;
    await this.connection.openUri(this.uri, {
      dbName: 'notika_dev', autoIndex: false, autoCreate: false,
      maxPoolSize: 5, serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000,
    });
    this.initialized = true;
  }

  async ready(): Promise<boolean> {
    if (!this.uri) return false;
    try {
      if (!this.initialized) {
        this.opening ??= this.connect().finally(() => { this.opening = undefined; });
      }
      await this.opening;
      if (this.connection.readyState !== 1 || !this.connection.db) return false;
      const result = await this.connection.db.command({ ping: 1 }, { timeoutMS: 3000 });
      return result.ok === 1;
    } catch {
      return false;
    }
  }

  transaction<T>(work: (session: ClientSession) => Promise<T>) {
    return this.connection.transaction(work);
  }

  async onApplicationShutdown() {
    await this.connection.destroy();
  }
}


