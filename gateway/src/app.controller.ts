import { Controller, Get } from '@nestjs/common';
import { AppService, HealthResponse, VersionResponse } from './app.service';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get('health')
  async getHealth(): Promise<HealthResponse> {
    return this.appService.getHealth();
  }

  @Get('version')
  getVersion(): VersionResponse {
    return this.appService.getVersion();
  }
}
