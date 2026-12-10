import { Module } from '@nestjs/common';
import { NightService } from './night.service.js';

@Module({
  providers: [NightService],
  exports: [NightService],
})
export class NightModule {}
