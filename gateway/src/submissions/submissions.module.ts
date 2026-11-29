import { Module } from '@nestjs/common';
import { SubmissionLookupController, SubmissionsController } from './submissions.controller';
import { SubmissionEventsService } from './submission-events.service';
import { SubmissionsService } from './submissions.service';
import { ClassOwnershipGuard } from '../common/guards/class-ownership.guard';

@Module({
  controllers: [SubmissionsController, SubmissionLookupController],
  providers: [SubmissionsService, SubmissionEventsService, ClassOwnershipGuard],
  exports: [SubmissionsService, SubmissionEventsService],
})
export class SubmissionsModule {}
