import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SpacesController } from './spaces.controller';
import { SpacesService } from './spaces.service';
import { EventsWorkerController } from './events-worker.controller';
import { CoupleInvitationsController } from './couple-invitations.controller';
import { CoupleInvitationsService } from './couple-invitations.service';
import { CircleJoinRequestsController } from './circle-join-requests.controller';
import { CircleJoinRequestsService } from './circle-join-requests.service';
import { EventInvitationsController } from './event-invitations.controller';
import { EventInvitationsService } from './event-invitations.service';

@Module({
  imports: [AuthModule],
  controllers: [SpacesController, EventsWorkerController, CoupleInvitationsController, CircleJoinRequestsController, EventInvitationsController],
  providers: [SpacesService, CoupleInvitationsService, CircleJoinRequestsService, EventInvitationsService],
})
export class SpacesModule {}
