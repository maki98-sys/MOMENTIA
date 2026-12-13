import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AlbumsController } from './albums.controller';
import { DigitalAlbumController } from './digital-album.controller';
import { AlbumsService } from './albums.service';
@Module({imports:[AuthModule],controllers:[AlbumsController,DigitalAlbumController],providers:[AlbumsService]})
export class AlbumsModule {}
