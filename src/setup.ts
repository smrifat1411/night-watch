import type { NestExpressApplication } from '@nestjs/platform-express';
import { HttpErrorFilter } from './http-error.filter.js';

/** HTTP setup shared by main.ts and the e2e tests. The app must be created with `bodyParser: false`. */
export function configureApp(app: NestExpressApplication): void {
  // Read every body as text whatever its Content-Type; /decide parses it, so any unreadable body is MALFORMED_JSON.
  app.useBodyParser('text', { type: () => true, limit: '10mb' });
  app.useGlobalFilters(new HttpErrorFilter());
}
