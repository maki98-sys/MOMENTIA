import { Module } from '@nestjs/common';
import { MetricsController } from './metrics.controller';
import { MetricsService } from './metrics.service';
import { OtlpTraceExporterService } from './otlp-trace-exporter.service';

@Module({
  controllers: [MetricsController],
  providers: [MetricsService, OtlpTraceExporterService],
  exports: [MetricsService, OtlpTraceExporterService],
})
export class ObservabilityModule {}
