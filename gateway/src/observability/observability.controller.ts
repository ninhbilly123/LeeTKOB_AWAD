import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { problemException } from '../common/http-problems';
import type { AuthenticatedRequest } from '../submissions/submissions.types';
import type { ObservabilityLogEntry, SubmissionTraceView } from './log-redactor';
import { ObservabilityService } from './observability.service';
import type { AdminObservabilitySnapshot, SloAlertsResponse } from './observability.types';
import { SloAlertService } from './slo-alert.service';

function parseBoundedLimit(raw: string | undefined, defaultLimit: number): number {
  if (raw === undefined || raw.trim() === '') {
    return defaultLimit;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      "Query parameter 'limit' must be an integer between 1 and 500.",
    );
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 500) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      "Query parameter 'limit' must be an integer between 1 and 500.",
    );
  }
  return parsed;
}

/**
 * Observability dashboard JSON, Prometheus metrics, structured log lookup,
 * distributed trace waterfall, and SLO alert endpoints (I4, PA#5 D3/D4).
 * GET routes permit both ADMIN and read-only OBSERVER; POST mutations remain ADMIN-only.
 */
@Controller('admin')
@UseGuards(JwtAuthGuard)
export class ObservabilityController {
  constructor(
    private readonly observabilityService: ObservabilityService,
    private readonly sloAlertService: SloAlertService,
  ) {}

  private assertObservabilityReadAccess(req: AuthenticatedRequest): void {
    if (req.user.role !== 'ADMIN' && req.user.role !== 'OBSERVER') {
      throw problemException(
        HttpStatus.FORBIDDEN,
        'Only administrators (ADMIN) or read-only observers (OBSERVER) may access system observability endpoints.',
      );
    }
  }

  private assertAdminWriteAccess(req: AuthenticatedRequest, detail: string): void {
    if (req.user.role !== 'ADMIN') {
      throw problemException(HttpStatus.FORBIDDEN, detail);
    }
  }

  @Get('observability')
  async getObservability(@Req() req: AuthenticatedRequest): Promise<AdminObservabilitySnapshot> {
    this.assertObservabilityReadAccess(req);
    return this.observabilityService.getSnapshot();
  }

  @Get('metrics')
  async getPrometheusMetrics(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ): Promise<void> {
    this.assertObservabilityReadAccess(req);
    const body = await this.observabilityService.getPrometheusText();
    res
      .status(HttpStatus.OK)
      .setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
      .send(body);
  }

  @Get('logs')
  async getObservabilityLogs(
    @Req() req: AuthenticatedRequest,
    @Query('submissionId') submissionId?: string,
    @Query('traceId') traceId?: string,
    @Query('limit') rawLimit?: string,
  ): Promise<{ items: ObservabilityLogEntry[] }> {
    this.assertObservabilityReadAccess(req);
    const limit = parseBoundedLimit(rawLimit, 200);
    const items = await this.observabilityService.getSubmissionLogs({
      submissionId: submissionId?.trim() || undefined,
      traceId: traceId?.trim() || undefined,
      limit,
    });
    return { items };
  }

  @Get('traces/:submissionId')
  async getSubmissionTrace(
    @Req() req: AuthenticatedRequest,
    @Param('submissionId') submissionId: string,
  ): Promise<SubmissionTraceView> {
    this.assertObservabilityReadAccess(req);
    const trimmed = submissionId?.trim();
    if (!trimmed) {
      throw problemException(HttpStatus.BAD_REQUEST, "Path parameter 'submissionId' is required.");
    }
    return this.observabilityService.getSubmissionTrace(trimmed);
  }

  @Get('alerts')
  async getSloAlerts(
    @Req() req: AuthenticatedRequest,
    @Query('limit') rawLimit?: string,
  ): Promise<SloAlertsResponse> {
    this.assertObservabilityReadAccess(req);
    const limit = parseBoundedLimit(rawLimit, 50);
    return this.sloAlertService.getAlertsStatus(limit);
  }

  @Post('alerts/evaluate')
  @HttpCode(HttpStatus.OK)
  async triggerSloEvaluation(
    @Req() req: AuthenticatedRequest,
    @Query('limit') rawLimit?: string,
  ): Promise<SloAlertsResponse> {
    this.assertAdminWriteAccess(
      req,
      'Only administrators (ADMIN) may trigger manual SLO alert evaluations.',
    );
    const limit = parseBoundedLimit(rawLimit, 50);
    return this.sloAlertService.evaluateNow(limit);
  }
}
