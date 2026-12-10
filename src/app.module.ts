import { Module } from '@nestjs/common';
import { DecideModule } from './decide/decide.module.js';
import { HealthController } from './health/health.controller.js';

@Module({
  imports: [DecideModule],
  controllers: [HealthController],
})
export class AppModule {}
