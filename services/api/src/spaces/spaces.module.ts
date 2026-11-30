import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SpacesController } from './spaces.controller';
import { SpacesService } from './spaces.service';
import { EventsWorkerController } from './events-worker.controller';
import { CoupleInvitationsController } from './couple-invitations.controller';
import { CoupleInvitationsService } from './couple-invitations.service';

@Module({
  imports: [AuthModule],
  controllers: [SpacesController, EventsWorkerController, CoupleInvitationsController],
  providers: [SpacesService, CoupleInvitationsService],
})
export class SpacesModule {}
