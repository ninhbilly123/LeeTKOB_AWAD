import { Module } from '@nestjs/common';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { ObservabilityController } from './observability.controller';
import { ObservabilityService } from './observability.service';
import { SloAlertService } from './slo-alert.service';

@Module({
  controllers: [ObservabilityController],
  providers: [ObservabilityService, SloAlertService, JwtAuthGuard],
  exports: [ObservabilityService, SloAlertService],
})
export class ObservabilityModule {}
