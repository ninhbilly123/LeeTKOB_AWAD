import {
  Controller,
  Get,
  Patch,
  Post,
  Param,
  Query,
  Body,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { SubmissionEventsService } from './submission-events.service';
import { SubmissionsService, TaReviewDecisionPayload } from './submissions.service';
import { ClassOwnershipGuard } from '../common/guards/class-ownership.guard';
import { JwtAuthGuard, JwtAuthenticatedRequest } from '../common/guards/jwt-auth.guard';
import {
  assertJsonContentType,
  problemException,
  UUID_V4_REGEX,
  ValidationFieldError,
} from '../common/http-problems';
import { AuthenticatedRequest, EvidenceLine, GradeAppealStatus } from './submissions.types';

function parseTaReviewDecisionPayload(body: Record<string, unknown>): TaReviewDecisionPayload {
  const fieldErrors: ValidationFieldError[] = [];

  const isDecisionValid =
    Boolean(body) && (body.decision === 'PASS' || body.decision === 'VIOLATION');
  if (!isDecisionValid) {
    fieldErrors.push({
      field: 'decision',
      message: "Field 'decision' is required and must be 'PASS' or 'VIOLATION'.",
    });
  }

  let deduction: number | undefined;
  if (body && body.deduction !== undefined) {
    if (
      typeof body.deduction !== 'number' ||
      !Number.isFinite(body.deduction) ||
      body.deduction < 0 ||
      body.deduction > 10
    ) {
      fieldErrors.push({
        field: 'deduction',
        message: "Field 'deduction' must be a finite number between 0 and 10.",
      });
    } else {
      deduction = body.deduction;
    }
  }

  let evidence: EvidenceLine[] | undefined;
  if (body && body.evidence !== undefined) {
    if (!Array.isArray(body.evidence)) {
      fieldErrors.push({
        field: 'evidence',
        message: "Field 'evidence' must be an array of { line, text } objects.",
      });
    } else {
      const parsedEvidence: EvidenceLine[] = [];
      body.evidence.forEach((raw, idx) => {
        const item = raw as Record<string, unknown>;
        if (
          !item ||
          typeof item.line !== 'number' ||
          !Number.isInteger(item.line) ||
          item.line < 1 ||
          typeof item.text !== 'string' ||
          item.text.trim().length === 0
        ) {
          fieldErrors.push({
            field: `evidence[${idx}]`,
            message: 'Each evidence item must contain integer line >= 1 and non-empty text.',
          });
        } else {
          parsedEvidence.push({ line: item.line, text: item.text });
        }
      });
      evidence = parsedEvidence;
    }
  }

  if (body && body.decision === 'VIOLATION' && (!evidence || evidence.length === 0)) {
    fieldErrors.push({
      field: 'evidence',
      message: 'Selecting VIOLATION requires at least one evidence line (FAQ-09).',
    });
  }

  let reason: string | null | undefined;
  if (body && body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== 'string') {
      fieldErrors.push({
        field: 'reason',
        message: "Field 'reason' must be a string or null.",
      });
    } else {
      reason = body.reason;
    }
  } else if (body && body.reason === null) {
    reason = null;
  }

  if (fieldErrors.length > 0) {
    throw problemException(HttpStatus.BAD_REQUEST, fieldErrors[0].message, undefined, fieldErrors);
  }

  return {
    decision: body.decision as 'PASS' | 'VIOLATION',
    deduction,
    evidence,
    reason,
  };
}

@Controller('labs')
export class SubmissionsController {
  constructor(
    private readonly submissionsService: SubmissionsService,
    private readonly submissionEvents: SubmissionEventsService,
  ) {}

  @Post(':labId/submissions')
  @HttpCode(201)
  @UseGuards(ClassOwnershipGuard)
  async createSubmission(
    @Param('labId') labId: string,
    @Body() body: Record<string, unknown>,
    @Headers('idempotency-key') idempotencyKey: string,
    @Headers('content-type') contentType: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    // Validate Content-Type
    if (!contentType || contentType.split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw new HttpException(
        {
          type: 'https://leetkob.edu.vn/errors/unsupported-media-type',
          title: 'Unsupported Media Type',
          status: HttpStatus.UNSUPPORTED_MEDIA_TYPE,
          detail: 'Requests must use Content-Type: application/json.',
        },
        HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      );
    }

    // Validate Idempotency-Key header presence and UUID v4 format
    if (!idempotencyKey || !UUID_V4_REGEX.test(idempotencyKey)) {
      throw new HttpException(
        {
          type: 'https://leetkob.edu.vn/errors/bad-request',
          title: 'Bad Request',
          status: HttpStatus.BAD_REQUEST,
          detail: "Header 'Idempotency-Key' is required and must be a valid UUID v4.",
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    // Validate body.code
    if (!body || typeof body.code !== 'string' || body.code.trim().length === 0) {
      throw new HttpException(
        {
          type: 'https://leetkob.edu.vn/errors/bad-request',
          title: 'Bad Request',
          status: HttpStatus.BAD_REQUEST,
          detail: 'Source code cannot be empty or whitespace-only.',
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    const codeByteLength = Buffer.byteLength(body.code, 'utf8');
    if (codeByteLength > 65536) {
      throw new HttpException(
        {
          type: 'https://leetkob.edu.vn/errors/bad-request',
          title: 'Bad Request',
          status: HttpStatus.BAD_REQUEST,
          detail: `Source code exceeds the 64 KB limit (current: ${codeByteLength} bytes).`,
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    const studentId = req.user.id;
    const result = await this.submissionsService.createSubmission(
      labId,
      studentId,
      body.code,
      idempotencyKey,
      req.receivedAt,
      req.requestId,
    );
    req.submissionId = result.id;

    res.setHeader('Location', `/labs/${labId}/submissions/${result.id}`);
    res.setHeader('Idempotency-Key', idempotencyKey);

    return result;
  }

  @Get(':labId/submissions')
  @UseGuards(JwtAuthGuard)
  async listSubmissions(
    @Param('labId') labId: string,
    @Req() req: JwtAuthenticatedRequest,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.submissionsService.listSubmissionsForUser(
      labId,
      req.user.id,
      req.user.role,
      cursor,
      limit,
    );
  }

  @Get(':labId/review-queue')
  @UseGuards(JwtAuthGuard)
  async getReviewQueue(
    @Param('labId') labId: string,
    @Query('scope') rawScope: string | undefined,
    @Req() req: JwtAuthenticatedRequest,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    if (rawScope !== undefined && rawScope !== 'counted' && rawScope !== 'all') {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        "Query parameter 'scope' must be 'counted' or 'all'.",
      );
    }
    const scope = rawScope === 'all' ? 'all' : 'counted';
    return this.submissionsService.getReviewQueueForTa(
      labId,
      req.user.id,
      req.user.role,
      scope,
      cursor,
      limit,
    );
  }

  @Get(':labId/submissions/:submissionId/review')
  @UseGuards(JwtAuthGuard)
  async getSubmissionReview(
    @Param('labId') labId: string,
    @Param('submissionId') submissionId: string,
    @Req() req: JwtAuthenticatedRequest,
  ) {
    return this.submissionsService.getSubmissionReviewForTa(
      labId,
      submissionId,
      req.user.id,
      req.user.role,
    );
  }

  @Get(':labId/submissions/:submissionId/source')
  @UseGuards(JwtAuthGuard)
  async getSubmissionSource(
    @Param('labId') labId: string,
    @Param('submissionId') submissionId: string,
    @Req() req: JwtAuthenticatedRequest,
  ) {
    return this.submissionsService.getSubmissionSourceForUser(
      labId,
      submissionId,
      req.user.id,
      req.user.role,
    );
  }

  @Get(':labId/submissions/:submissionId/events')
  @UseGuards(JwtAuthGuard)
  async streamSubmissionEvents(
    @Param('labId') labId: string,
    @Param('submissionId') submissionId: string,
    @Req() req: JwtAuthenticatedRequest,
    @Res() res: Response,
  ) {
    await this.submissionEvents.streamSubmissionEvents({
      req,
      res,
      submissionId,
      fetchSnapshot: () =>
        this.submissionsService.getSubmissionResultForUser(
          labId,
          submissionId,
          req.user.id,
          req.user.role,
        ),
    });
  }

  @Get(':labId/submissions/:submissionId')
  @UseGuards(JwtAuthGuard)
  async getSubmissionResult(
    @Param('labId') labId: string,
    @Param('submissionId') submissionId: string,
    @Req() req: JwtAuthenticatedRequest,
  ) {
    return this.submissionsService.getSubmissionResultForUser(
      labId,
      submissionId,
      req.user.id,
      req.user.role,
    );
  }

  @Patch(':labId/submissions/:submissionId/findings/:findingId')
  @UseGuards(JwtAuthGuard)
  async reviewFinding(
    @Param('labId') labId: string,
    @Param('submissionId') submissionId: string,
    @Param('findingId') findingId: string,
    @Body() body: Record<string, unknown>,
    @Headers('content-type') contentType: string | undefined,
    @Req() req: JwtAuthenticatedRequest,
  ) {
    assertJsonContentType(contentType);
    const payload = parseTaReviewDecisionPayload(body);
    return this.submissionsService.reviewFindingForTa(
      labId,
      submissionId,
      findingId,
      req.user.id,
      req.user.role,
      payload,
    );
  }

  @Patch(':labId/submissions/:submissionId/manual-score')
  @UseGuards(JwtAuthGuard)
  async setManualScore(
    @Param('labId') labId: string,
    @Param('submissionId') submissionId: string,
    @Body() body: Record<string, unknown>,
    @Headers('content-type') contentType: string | undefined,
    @Req() req: JwtAuthenticatedRequest,
  ) {
    assertJsonContentType(contentType);
    const fieldErrors: ValidationFieldError[] = [];

    const hasScore = Boolean(body) && Object.prototype.hasOwnProperty.call(body, 'score');
    let parsedScore: number | null = null;
    if (!hasScore) {
      fieldErrors.push({
        field: 'score',
        message: "Field 'score' is required and must be null or a finite number between 0 and 10.",
      });
    } else if (body.score === null) {
      parsedScore = null;
    } else if (
      typeof body.score !== 'number' ||
      !Number.isFinite(body.score) ||
      body.score < 0 ||
      body.score > 10
    ) {
      fieldErrors.push({
        field: 'score',
        message: "Field 'score' must be null or a finite number between 0 and 10.",
      });
    } else {
      parsedScore = body.score;
    }

    const rawReason = body && typeof body.reason === 'string' ? body.reason.trim() : '';
    if (rawReason.length === 0) {
      fieldErrors.push({
        field: 'reason',
        message:
          "Field 'reason' is required and must explain the manual score adjustment (FAQ-04, FAQ-12).",
      });
    } else if (rawReason.length > 2000) {
      fieldErrors.push({
        field: 'reason',
        message: "Field 'reason' must not exceed 2000 characters.",
      });
    }

    if (fieldErrors.length > 0) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        fieldErrors[0].message,
        undefined,
        fieldErrors,
      );
    }

    return this.submissionsService.setManualScoreForTa(
      labId,
      submissionId,
      req.user.id,
      req.user.role,
      parsedScore,
      rawReason,
    );
  }

  @Post(':labId/review-queue/bulk-approve-hard-rule')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  async bulkApproveHardRule(
    @Param('labId') labId: string,
    @Body() body: Record<string, unknown> | undefined,
    @Req() req: JwtAuthenticatedRequest,
  ) {
    const constraintCode =
      body && typeof body.constraintCode === 'string' && body.constraintCode.trim().length > 0
        ? body.constraintCode.trim()
        : undefined;
    const reason =
      body && typeof body.reason === 'string' && body.reason.trim().length > 0
        ? body.reason.trim()
        : null;
    return this.submissionsService.bulkApproveHardRuleForTa(
      labId,
      req.user.id,
      req.user.role,
      constraintCode,
      reason,
    );
  }

  @Post(':labId/publish')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  async publishLab(@Param('labId') labId: string, @Req() req: JwtAuthenticatedRequest) {
    return this.submissionsService.publishLabForTa(labId, req.user.id, req.user.role);
  }

  @Post(':labId/submissions/:submissionId/findings/:findingId/appeals')
  @HttpCode(201)
  @UseGuards(JwtAuthGuard)
  async submitGradeAppeal(
    @Param('labId') labId: string,
    @Param('submissionId') submissionId: string,
    @Param('findingId') findingId: string,
    @Body() body: Record<string, unknown>,
    @Headers('content-type') contentType: string | undefined,
    @Req() req: JwtAuthenticatedRequest,
  ) {
    assertJsonContentType(contentType);
    const rawReason = body && typeof body.reason === 'string' ? body.reason.trim() : '';
    const fieldErrors: ValidationFieldError[] = [];
    if (rawReason.length === 0) {
      fieldErrors.push({
        field: 'reason',
        message:
          'Field "reason" is required and must explain why the deduction is disputed (FAQ-13).',
      });
    } else if (rawReason.length > 2000) {
      fieldErrors.push({
        field: 'reason',
        message: 'Field "reason" must not exceed 2000 characters.',
      });
    }
    if (fieldErrors.length > 0) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        fieldErrors[0].message,
        undefined,
        fieldErrors,
      );
    }
    return this.submissionsService.submitGradeAppealForStudent(
      labId,
      submissionId,
      findingId,
      req.user.id,
      req.user.role,
      rawReason,
    );
  }

  @Get(':labId/appeals')
  @UseGuards(JwtAuthGuard)
  async listLabAppeals(
    @Param('labId') labId: string,
    @Query('status') rawStatus: string | undefined,
    @Req() req: JwtAuthenticatedRequest,
  ) {
    let statusFilter: GradeAppealStatus | undefined;
    if (rawStatus !== undefined && rawStatus !== '' && rawStatus !== 'ALL') {
      if (rawStatus !== 'PENDING' && rawStatus !== 'ACCEPTED' && rawStatus !== 'REJECTED') {
        throw problemException(
          HttpStatus.BAD_REQUEST,
          "Query parameter 'status' must be 'ALL', 'PENDING', 'ACCEPTED', or 'REJECTED'.",
        );
      }
      statusFilter = rawStatus;
    }
    return this.submissionsService.listGradeAppealsForTa(
      labId,
      req.user.id,
      req.user.role,
      statusFilter,
    );
  }

  @Patch(':labId/appeals/:appealId')
  @UseGuards(JwtAuthGuard)
  async resolveGradeAppeal(
    @Param('labId') labId: string,
    @Param('appealId') appealId: string,
    @Body() body: Record<string, unknown>,
    @Headers('content-type') contentType: string | undefined,
    @Req() req: JwtAuthenticatedRequest,
  ) {
    assertJsonContentType(contentType);
    const fieldErrors: ValidationFieldError[] = [];
    const decision =
      body && (body.decision === 'ACCEPTED' || body.decision === 'REJECTED') ? body.decision : null;
    if (!decision) {
      fieldErrors.push({
        field: 'decision',
        message: "Field 'decision' is required and must be 'ACCEPTED' or 'REJECTED'.",
      });
    }
    const rawReason = body && typeof body.reason === 'string' ? body.reason.trim() : '';
    if (rawReason.length === 0) {
      fieldErrors.push({
        field: 'reason',
        message:
          'Resolving a grade appeal (ACCEPTED or REJECTED) requires a non-empty reason (FAQ-13, FAQ-14).',
      });
    } else if (rawReason.length > 2000) {
      fieldErrors.push({
        field: 'reason',
        message: "Field 'reason' must not exceed 2000 characters.",
      });
    }
    if (fieldErrors.length > 0) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        fieldErrors[0].message,
        undefined,
        fieldErrors,
      );
    }
    return this.submissionsService.resolveGradeAppealForTa(
      labId,
      appealId,
      req.user.id,
      req.user.role,
      decision!,
      rawReason,
    );
  }
}

/**
 * Direct submission tracking lookup (`GET /submissions/:submissionId`) used by the Web UI
 * (`web/src/api/http-client.ts`) — delegates to the exact same role/ownership & Syllabus Rule
 * checks as `/labs/:labId/submissions/:submissionId` and `/review`.
 */
@Controller('submissions')
@UseGuards(JwtAuthGuard)
export class SubmissionLookupController {
  constructor(
    private readonly submissionsService: SubmissionsService,
    private readonly submissionEvents: SubmissionEventsService,
  ) {}

  @Get(':submissionId/events')
  async streamEventsById(
    @Param('submissionId') submissionId: string,
    @Req() req: JwtAuthenticatedRequest,
    @Res() res: Response,
  ) {
    if (req.user.role === 'OBSERVER') {
      throw problemException(
        HttpStatus.FORBIDDEN,
        'Read-only OBSERVER accounts may only access system observability endpoints.',
      );
    }
    const sub = await this.submissionsService.getSubmission(submissionId);
    if (!sub) {
      throw problemException(HttpStatus.NOT_FOUND, `Submission '${submissionId}' was not found.`);
    }
    await this.submissionEvents.streamSubmissionEvents({
      req,
      res,
      submissionId: sub.id,
      fetchSnapshot: () =>
        this.submissionsService.getSubmissionResultForUser(
          sub.labId,
          sub.id,
          req.user.id,
          req.user.role,
        ),
    });
  }

  @Get(':submissionId/source')
  async getSourceById(
    @Param('submissionId') submissionId: string,
    @Req() req: JwtAuthenticatedRequest,
  ) {
    if (req.user.role === 'OBSERVER') {
      throw problemException(
        HttpStatus.FORBIDDEN,
        'Read-only OBSERVER accounts may only access system observability endpoints.',
      );
    }
    const sub = await this.submissionsService.getSubmission(submissionId);
    if (!sub) {
      throw problemException(HttpStatus.NOT_FOUND, `Submission '${submissionId}' was not found.`);
    }
    return this.submissionsService.getSubmissionSourceForUser(
      sub.labId,
      sub.id,
      req.user.id,
      req.user.role,
    );
  }

  @Get(':submissionId')
  async getById(@Param('submissionId') submissionId: string, @Req() req: JwtAuthenticatedRequest) {
    if (req.user.role === 'OBSERVER') {
      throw problemException(
        HttpStatus.FORBIDDEN,
        'Read-only OBSERVER accounts may only access system observability endpoints.',
      );
    }
    const sub = await this.submissionsService.getSubmission(submissionId);
    if (!sub) {
      throw problemException(HttpStatus.NOT_FOUND, `Submission '${submissionId}' was not found.`);
    }
    if (req.user.role === 'STUDENT') {
      return this.submissionsService.getSubmissionResultForUser(
        sub.labId,
        sub.id,
        req.user.id,
        req.user.role,
      );
    }
    return this.submissionsService.getSubmissionReviewForTa(
      sub.labId,
      sub.id,
      req.user.id,
      req.user.role,
    );
  }
}
