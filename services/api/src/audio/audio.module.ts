import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ObservabilityModule } from '../observability/observability.module';
import { OidcBearerGuard } from '../auth/oidc-bearer.guard';
import { AudioController } from './audio.controller';
import { AudioGateway } from './audio.gateway';
import { AudioService } from './audio.service';
import { AudioWorkerController } from './audio-worker.controller';

@Module({
  imports: [AuthModule, ObservabilityModule],
  controllers: [AudioController, AudioWorkerController],
  providers: [AudioService, AudioGateway, OidcBearerGuard],
})
export class AudioModule {}
