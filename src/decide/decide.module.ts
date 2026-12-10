import { Module } from '@nestjs/common';
import { NightModule } from '../night/night.module.js';
import { DecideController } from './decide.controller.js';

@Module({
  imports: [NightModule],
  controllers: [DecideController],
})
export class DecideModule {}
