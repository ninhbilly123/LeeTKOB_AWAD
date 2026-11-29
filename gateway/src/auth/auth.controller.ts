import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard, JwtAuthenticatedRequest } from '../common/guards/jwt-auth.guard';
import {
  assertJsonContentType,
  problemException,
  ValidationFieldError,
} from '../common/http-problems';
import { UserProfile } from '../submissions/submissions.types';
import { AuthService, LoginResponse } from './auth.service';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_REGEX = /^[A-Za-z0-9._-]+$/;

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  @HttpCode(201)
  async register(
    @Body() body: Record<string, unknown>,
    @Headers('content-type') contentType: string | undefined,
  ): Promise<LoginResponse> {
    assertJsonContentType(contentType);

    const displayName = body && typeof body.displayName === 'string' ? body.displayName.trim() : '';
    const email = body && typeof body.email === 'string' ? body.email.trim() : '';
    const password = body && typeof body.password === 'string' ? body.password : '';
    const rawUsername =
      body && body.username !== undefined && body.username !== null ? body.username : undefined;

    const fieldErrors: ValidationFieldError[] = [];
    if (displayName.length === 0 || displayName.length > 120) {
      fieldErrors.push({
        field: 'displayName',
        message: "Field 'displayName' is required and must be 1..120 characters.",
      });
    }
    if (email.length === 0 || email.length > 254 || !EMAIL_REGEX.test(email)) {
      fieldErrors.push({
        field: 'email',
        message: "Field 'email' must be a valid email address.",
      });
    }
    if (password.length < 8 || password.length > 128) {
      fieldErrors.push({
        field: 'password',
        message: "Field 'password' must be between 8 and 128 characters.",
      });
    }

    let username: string | undefined;
    if (rawUsername !== undefined) {
      if (
        typeof rawUsername !== 'string' ||
        rawUsername.trim().length < 3 ||
        rawUsername.trim().length > 64 ||
        !USERNAME_REGEX.test(rawUsername.trim())
      ) {
        fieldErrors.push({
          field: 'username',
          message: "Field 'username' must be 3..64 ASCII letters, digits, '.', '_', or '-'.",
        });
      } else {
        username = rawUsername.trim();
      }
    }

    if (fieldErrors.length > 0) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        fieldErrors[0].message,
        undefined,
        fieldErrors,
      );
    }

    return this.authService.register({ displayName, email, password, username });
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: Record<string, unknown>,
    @Headers('content-type') contentType: string | undefined,
  ): Promise<LoginResponse> {
    assertJsonContentType(contentType);

    const rawIdentifier =
      body && typeof body.username === 'string' && body.username.trim().length > 0
        ? body.username.trim()
        : body && typeof body.email === 'string' && body.email.trim().length > 0
          ? body.email.trim()
          : '';

    const fieldErrors: ValidationFieldError[] = [];
    if (!body || rawIdentifier.length === 0) {
      fieldErrors.push({
        field: 'username',
        message: 'Field username (or email) must be a non-empty string.',
      });
    }
    if (!body || typeof body.password !== 'string' || body.password.length === 0) {
      fieldErrors.push({
        field: 'password',
        message: 'Field password must be a non-empty string.',
      });
    }

    if (fieldErrors.length > 0) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        'Both username (or email) and password must be non-empty strings.',
        undefined,
        fieldErrors,
      );
    }

    return this.authService.login(rawIdentifier, body.password as string);
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Body() body: Record<string, unknown>,
    @Headers('content-type') contentType: string | undefined,
  ): Promise<LoginResponse> {
    assertJsonContentType(contentType);
    const refreshToken =
      body && typeof body.refreshToken === 'string' ? body.refreshToken.trim() : '';
    if (refreshToken.length === 0) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        "Field 'refreshToken' must be a non-empty string.",
        undefined,
        [{ field: 'refreshToken', message: "Field 'refreshToken' must be a non-empty string." }],
      );
    }
    return this.authService.refresh(refreshToken);
  }

  @Post('logout')
  @HttpCode(200)
  async logout(
    @Body() body: Record<string, unknown>,
    @Headers('content-type') contentType: string | undefined,
  ): Promise<{ revoked: true }> {
    assertJsonContentType(contentType);
    const refreshToken =
      body && typeof body.refreshToken === 'string' ? body.refreshToken.trim() : '';
    if (refreshToken.length === 0) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        "Field 'refreshToken' must be a non-empty string.",
        undefined,
        [{ field: 'refreshToken', message: "Field 'refreshToken' must be a non-empty string." }],
      );
    }
    return this.authService.logout(refreshToken);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async me(@Req() req: JwtAuthenticatedRequest): Promise<UserProfile> {
    return this.authService.getCurrentUser(req.user.id);
  }
}

@Controller('users')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(private readonly authService: AuthService) {}

  @Get()
  async listUsers(
    @Req() req: JwtAuthenticatedRequest,
    @Query('role') role?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<{ items: UserProfile[]; nextCursor: string | null }> {
    if (req.user.role !== 'ADMIN') {
      throw problemException(
        HttpStatus.FORBIDDEN,
        'Only ADMIN users may list directory users (FAQ-01).',
      );
    }
    return this.authService.listUsers(role, cursor, limit);
  }
}
