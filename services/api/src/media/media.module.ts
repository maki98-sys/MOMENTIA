import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MediaController } from './media.controller';
import { MediaOperationsController } from './media-operations.controller';
import { MediaService } from './media.service';
import { MediaProcessingController } from './media-processing.controller';
import { MediaProcessingService } from './media-processing.service';
import { MediaInventoryService } from './media-inventory.service';
import { LocalMediaStorage, MediaStorage, RoutedMediaStorage, S3MediaStorage } from './media-storage.service';

@Module({
  imports:[AuthModule],
  controllers:[MediaController,MediaProcessingController,MediaOperationsController],
  providers:[
    MediaService,
    MediaProcessingService,
    MediaInventoryService,
    LocalMediaStorage,
    S3MediaStorage,
    {
      provide: MediaStorage,
      useFactory: (local: LocalMediaStorage, remote: S3MediaStorage) => new RoutedMediaStorage(local,remote),
      inject: [LocalMediaStorage, S3MediaStorage],
    },
  ],
})
export class MediaModule {}
