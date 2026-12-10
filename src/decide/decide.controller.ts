import { Body, Controller, HttpCode, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { NightService } from '../night/night.service.js';
import { parseEvent } from './event.schema.js';

@Controller('decide')
export class DecideController {
  constructor(private readonly nights: NightService) {}

  /** The body arrives as raw text (see main.ts) so every unreadable body is MALFORMED_JSON. */
  @Post()
  @HttpCode(200)
  async decide(@Body() raw: unknown, @Res({ passthrough: true }) res: Response) {
    const parsed = parseEvent(raw);
    const reply = 'error' in parsed ? { status: 400, body: { error: parsed.error } } : await this.nights.submit(parsed.event);
    res.status(reply.status);
    return reply.body;
  }
}
