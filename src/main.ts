import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { setupDocs } from './docs.js';
import { configureApp } from './setup.js';

const app = await NestFactory.create<NestExpressApplication>(AppModule, {
  bodyParser: false,
  logger: new ConsoleLogger({ json: true, logLevels: ['log', 'warn', 'error', 'fatal'] }),
});

configureApp(app);
setupDocs(app);

const server = app.getHttpServer();
server.keepAliveTimeout = 65_000; // outlive the host proxy's idle timeout; Node's default of 5 s causes sporadic 502s
server.headersTimeout = 66_000; // must stay above keepAliveTimeout

await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
