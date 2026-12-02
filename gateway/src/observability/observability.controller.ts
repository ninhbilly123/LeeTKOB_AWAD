import { Controller, Get, HttpStatus, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { problemException } from '../common/http-problems';
import type { AuthenticatedRequest } from '../submissions/submissions.types';
import { ObservabilityService } from './observability.service';
import type { AdminObservabilitySnapshot } from './observability.types';

/** Admin-only observability dashboard JSON and Prometheus metrics endpoints (I4, E3, I1). */
@Controller('admin')
@UseGuards(JwtAuthGuard)
export class ObservabilityController {
  constructor(private readonly observabilityService: ObservabilityService) {}

  private assertAdmin(req: AuthenticatedRequest): void {
    if (req.user.role !== 'ADMIN') {
      throw problemException(
        HttpStatus.FORBIDDEN,
        'Only administrators (ADMIN) may access system observability and LLM usage metrics.',
      );
    }
  }

  @Get('observability')
  async getObservability(@Req() req: AuthenticatedRequest): Promise<AdminObservabilitySnapshot> {
    this.assertAdmin(req);
    return this.observabilityService.getSnapshot();
  }

  @Get('metrics')
  async getPrometheusMetrics(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ): Promise<void> {
    this.assertAdmin(req);
    const body = await this.observabilityService.getPrometheusText();
    res
      .status(HttpStatus.OK)
      .setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
      .send(body);
  }
}
