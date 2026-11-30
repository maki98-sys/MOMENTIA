import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ObservabilityModule } from '../observability/observability.module';
import { ModerationController } from './moderation.controller';
import { ModerationService } from './moderation.service';
@Module({imports:[AuthModule,ObservabilityModule],controllers:[ModerationController],providers:[ModerationService]})
export class ModerationModule {}
