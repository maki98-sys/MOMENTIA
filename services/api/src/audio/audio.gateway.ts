import {
  ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect,
  OnGatewayInit, SubscribeMessage, WebSocketGateway, WebSocketServer,
} from '@nestjs/websockets';
import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Optional } from '@nestjs/common';
import type { Server, Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'redis';
import { OidcTokenVerifier } from '../auth/oidc-token-verifier.service';
import { OidcIdentityService } from '../auth/oidc-identity.service';
import { AudioService } from './audio.service';
import { MetricsService } from '../observability/metrics.service';

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const room = (id: string) => `audio-session:${id}`;

@Injectable()
@WebSocketGateway({
  namespace: '/audio',
  cors: {
    origin: (process.env.CORS_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean),
    credentials: true,
  },
  transports: ['websocket'],
})
export class AudioGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleInit, OnModuleDestroy {
  @WebSocketServer() server!: Server;
  private readonly logger = new Logger(AudioGateway.name);
  private cleanupTimer?: ReturnType<typeof setInterval>;
  private readonly socketOperations = new WeakMap<Socket, Promise<unknown>>();
  private redisPublisher?: ReturnType<typeof createClient>;
  private redisSubscriber?: ReturnType<typeof createClient>;

  constructor(
    private readonly verifier: OidcTokenVerifier,
    private readonly identities: OidcIdentityService,
    private readonly audio: AudioService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  private async measureRedisOperation<T>(
    operation: 'publisher_connect' | 'subscriber_connect' | 'adapter_setup' | 'publisher_disconnect' | 'subscriber_disconnect',
    action: () => Promise<T> | T,
  ): Promise<T> {
    const startedAt = Date.now();
    let outcome: 'success' | 'error' = 'success';
    try {
      return await action();
    } catch (error) {
      outcome = 'error';
      throw error;
    } finally {
      this.metrics?.recordRedisOperation(operation, outcome, Date.now() - startedAt);
    }
  }

  async afterInit() {
    const redisUrl=process.env.AUDIO_REDIS_URL;
    if(redisUrl) {
      const publisher=createClient({url:redisUrl});
      const subscriber=publisher.duplicate();
      publisher.on('error',error=>this.logger.error('Social Audio Redis publisher error.',error));
      subscriber.on('error',error=>this.logger.error('Social Audio Redis subscriber error.',error));
      try {
        await Promise.all([
          this.measureRedisOperation('publisher_connect', () => publisher.connect()),
          this.measureRedisOperation('subscriber_connect', () => subscriber.connect()),
        ]);
        await this.measureRedisOperation('adapter_setup', () => {
          this.server.adapter(createAdapter(publisher, subscriber));
        });
        this.redisPublisher=publisher;
        this.redisSubscriber=subscriber;
        this.logger.log('Social Audio Redis adapter connected; cross-instance broadcasts enabled.');
      } catch(error) {
        this.logger.error('Social Audio Redis adapter could not connect; realtime is running in single-instance mode.',error instanceof Error?error.stack:undefined);
        await Promise.allSettled([publisher.quit(),subscriber.quit()]);
        if (process.env.NODE_ENV === 'production') {
          throw new Error('AUDIO_REDIS_CONNECTION_REQUIRED_IN_PRODUCTION');
        }
      }
    } else {
      if (process.env.NODE_ENV === 'production') {
        throw new Error('AUDIO_REDIS_URL_REQUIRED_IN_PRODUCTION');
      }
      this.logger.warn('AUDIO_REDIS_URL is not configured; realtime broadcasts are limited to this API instance.');
    }
    this.logger.log('Social Audio realtime gateway initialized.');
  }

  onModuleInit() {
    const configured = Number(process.env.AUDIO_PRESENCE_TIMEOUT_SECONDS ?? 45);
    const timeout = Number.isSafeInteger(configured) && configured >= 15 && configured <= 3600 ? configured : 45;
    this.cleanupTimer = setInterval(() => {
      void this.expireStaleParticipants(timeout);
    }, 15_000);
    this.cleanupTimer.unref?.();
  }

  async onModuleDestroy() {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    await Promise.allSettled([
      ...(this.redisPublisher ? [this.measureRedisOperation('publisher_disconnect', () => this.redisPublisher!.quit())] : []),
      ...(this.redisSubscriber ? [this.measureRedisOperation('subscriber_disconnect', () => this.redisSubscriber!.quit())] : []),
    ]);
  }

  private async expireStaleParticipants(timeoutSeconds: number) {
    try {
      const sessionIds = await this.audio.cleanupStaleParticipants(timeoutSeconds);
      for (const sessionId of sessionIds) {
        this.server?.to(room(sessionId)).emit('audio:presence:expired', { sessionId });
        const sockets = await this.server?.in(room(sessionId)).fetchSockets();
        for (const socket of sockets ?? []) {
          const userId = socket.data.userId;
          if (typeof userId !== 'string' || !(await this.audio.isActiveParticipant(userId,sessionId,timeoutSeconds))) {
            await socket.leave(room(sessionId));
            socket.disconnect(true);
          }
        }
      }
    } catch (error) {
      this.logger.error('Could not expire stale Social Audio participants.', error instanceof Error ? error.stack : undefined);
    }
  }

  async handleConnection(client: Socket) {
    try {
      const token = client.handshake.auth?.accessToken;
      if (typeof token !== 'string' || token.length > 8192 || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) {
        client.disconnect(true);
        return;
      }
      const principal = await this.verifier.verifyAccessToken(token);
      const identity = await this.identities.resolveOrProvision(principal);
      client.data.userId = identity.userId;
    } catch {
      client.disconnect(true);
    }
  }

  private runSocketOperation<T>(client: Socket, operation: () => Promise<T>): Promise<T> {
    const previous = this.socketOperations.get(client) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.socketOperations.set(client, current);
    void current.then(
      () => { if (this.socketOperations.get(client) === current) this.socketOperations.delete(client); },
      () => { if (this.socketOperations.get(client) === current) this.socketOperations.delete(client); },
    );
    return current;
  }

  private async leavePresenceIfLastSocket(client: Socket, userId: string, sessionId: string) {
    // Remove this connection first, then inspect the room across all API instances.
    await client.leave(room(sessionId));
    const remainingSockets = await this.server?.in(room(sessionId)).fetchSockets();
    const sameUserStillConnected = (remainingSockets ?? []).some(socket => socket.data.userId === userId);
    if (!sameUserStillConnected) {
      await this.audio.leave(userId,sessionId);
      await this.publishSession(userId,sessionId,'audio:participant:left');
    }
  }

  async removeUserFromSession(userId: string, sessionId: string) {
    const sockets = await this.server?.in(room(sessionId)).fetchSockets();
    for (const socket of sockets ?? []) {
      if (socket.data.userId === userId) {
        // Serialize REST revocation with a pending join/heartbeat on this socket.
        await this.runSocketOperation(socket as unknown as Socket, async () => {
          // A join may have committed after the REST leave transaction but before
          // this queued revocation. Re-check and close that newly active presence.
          if (await this.audio.isActiveParticipant(userId, sessionId)) {
            await this.audio.leave(userId, sessionId);
          }
          await socket.leave(room(sessionId));
          if (socket.data.sessionId === sessionId) delete socket.data.sessionId;
        });
      }
    }
  }

  async handleDisconnect(client: Socket) {
    return this.runSocketOperation(client, async () => {
    const sessionId = client.data.sessionId;
    const userId = client.data.userId;
    if (typeof sessionId === 'string') {
      if (typeof userId === 'string') {
        try {
          await this.leavePresenceIfLastSocket(client,userId,sessionId);
        } catch {
          // The REST leave path or a revocation may already have ended participation.
        }
      } else {
        await client.leave(room(sessionId));
      }
      delete client.data.sessionId;
    }
    });
  }

  @SubscribeMessage('audio:join')
  async join(@ConnectedSocket() client: Socket, @MessageBody() payload: { sessionId?: unknown }) {
    return this.runSocketOperation(client, async () => {
    const userId = client.data.userId;
    const sessionId = payload?.sessionId;
    if (typeof userId !== 'string' || typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) {
      return { event: 'audio:error', data: { code: 'INVALID_SESSION' } };
    }
    try {
      const previous = client.data.sessionId;
      if (typeof previous === 'string' && previous !== sessionId) {
        try {
          await this.leavePresenceIfLastSocket(client,userId,previous);
        } catch {
          // A stale or revoked previous participation is cleaned up by presence expiry.
          await client.leave(room(previous));
        }
      }
      await this.audio.join(userId, sessionId);
      const snapshot = await this.audio.getSession(userId, sessionId);
      await client.join(room(sessionId));
      client.data.sessionId = sessionId;
      // REST leave can commit after audio.join but before this socket enters the room.
      // Revalidate after joining so a REST leave cannot miss a pending socket join.
      if (!(await this.audio.isActiveParticipant(userId, sessionId))) {
        await client.leave(room(sessionId));
        delete client.data.sessionId;
        return { event: 'audio:error', data: { code: 'PARTICIPATION_INACTIVE' } };
      }
      client.emit('audio:snapshot', snapshot);
      this.server.to(room(sessionId)).emit('audio:participant:joined', { sessionId, userId, serverVersion: snapshot.server_version });
      return { event: 'audio:joined', data: { sessionId, serverVersion: snapshot.server_version } };
    } catch {
      if (client.data.sessionId === sessionId) {
        await client.leave(room(sessionId));
        delete client.data.sessionId;
      }
      return { event: 'audio:error', data: { code: 'SESSION_ACCESS_DENIED' } };
    }
    });
  }

  @SubscribeMessage('audio:leave')
  async leave(@ConnectedSocket() client: Socket) {
    return this.runSocketOperation(client, async () => {
    const sessionId = client.data.sessionId;
    const userId = client.data.userId;
    if (typeof sessionId === 'string') {
      if (typeof userId === 'string') {
        try {
          await this.leavePresenceIfLastSocket(client,userId,sessionId);
        } catch {
          // Always leave the socket room even if participation already ended.
          await client.leave(room(sessionId));
        }
      } else {
        await client.leave(room(sessionId));
      }
    }
    delete client.data.sessionId;
    return { event: 'audio:left', data: { sessionId: sessionId ?? null } };
    });
  }

  @SubscribeMessage('audio:heartbeat')
  async heartbeat(@ConnectedSocket() client: Socket) {
    return this.runSocketOperation(client, async () => {
      const userId = client.data.userId;
      const sessionId = client.data.sessionId;
      if (typeof userId !== 'string' || typeof sessionId !== 'string') {
        return { event: 'audio:error', data: { code: 'NOT_IN_SESSION' } };
      }
      try {
        const result = await this.audio.heartbeat(userId, sessionId);
        return { event: 'audio:heartbeat:ack', data: result };
      } catch {
        await client.leave(room(sessionId));
        delete client.data.sessionId;
        client.disconnect(true);
        return { event: 'audio:error', data: { code: 'PARTICIPATION_INACTIVE' } };
      }
    });
  }

  async publishSession(userId: string, sessionId: string, event: string) {
    const snapshot = await this.audio.getSession(userId, sessionId);
    this.server.to(room(sessionId)).emit(event, snapshot);
    return snapshot;
  }
}
