import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { OidcBearerGuard } from '../auth/oidc-bearer.guard';
import { CoupleJournalService } from './couple-journal.service';
@Controller('spaces/:spaceId/couple-journal')
@UseGuards(OidcBearerGuard)
export class CoupleJournalController{
 constructor(private readonly journal:CoupleJournalService){}
 @Get() list(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string,@Query('limit') limit?:string,@Query('deviceId') deviceId?:string){return this.journal.list(spaceId,req.userId!,Number(limit)||30,deviceId);}
 @Put('verification') verifyKey(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string,@Body() body:unknown){return this.journal.putKeyVerification(spaceId,req.userId!,body);}
 @Get('verification') verificationStatus(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string,@Query('keyVersion') keyVersion?:string,@Query('safetyNumber') safetyNumber?:string){return this.journal.getKeyVerificationStatus(spaceId,req.userId!,keyVersion??'',safetyNumber??'');}
 @Put('device-keys') registerDeviceKey(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string,@Body() body:unknown){return this.journal.registerDeviceKey(spaceId,req.userId!,body);}
 @Get('key-status') keyStatus(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string){return this.journal.getDeviceKeyStatus(spaceId,req.userId!);}
 @Get('device-keys') listDeviceKeys(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string,@Query('keyVersion') keyVersion?:string){return this.journal.listDeviceKeys(spaceId,req.userId!,keyVersion);}
 @Delete('device-keys/:deviceId') revokeDeviceKey(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string,@Param('deviceId') deviceId:string){return this.journal.revokeDeviceKey(spaceId,req.userId!,deviceId);}
 @Put('device-key-envelope') putDeviceKeyEnvelope(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string,@Body() body:unknown){return this.journal.putDeviceKeyEnvelope(spaceId,req.userId!,body);}
 @Get('device-key-envelope/:deviceId') getDeviceKeyEnvelope(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string,@Param('deviceId') deviceId:string,@Query('keyVersion') keyVersion?:string){return this.journal.getDeviceKeyEnvelope(spaceId,req.userId!,deviceId,keyVersion);}
 @Put('key-envelope') putKeyEnvelope(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string,@Body() body:unknown){return this.journal.putKeyEnvelope(spaceId,req.userId!,body);}
 @Get('key-envelope') getKeyEnvelope(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string,@Query('keyVersion') keyVersion?:string){return this.journal.getKeyEnvelope(spaceId,req.userId!,keyVersion);}
 @Post() create(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string,@Body() body:unknown){return this.journal.create(spaceId,req.userId!,body);}
 @Patch(':entryId') update(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string,@Param('entryId') entryId:string,@Body() body:unknown){return this.journal.update(spaceId,entryId,req.userId!,body);}
 @Delete(':entryId') remove(@Req() req:Request&AuthenticatedRequest,@Param('spaceId') spaceId:string,@Param('entryId') entryId:string){return this.journal.remove(spaceId,entryId,req.userId!);}
}
