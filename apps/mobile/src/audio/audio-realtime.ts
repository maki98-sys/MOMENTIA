import { io, type Socket } from 'socket.io-client';
import { env } from '../config/env';
import { tokenStore } from '../auth/token-store';

export type AudioRealtimeEvent = {
  name: string;
  data: unknown;
};

export type AudioConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

type AudioRealtimeOptions = {
  onEvent?: (event: AudioRealtimeEvent) => void;
  onConnectionState?: (state: AudioConnectionState) => void;
  onError?: (error: Error) => void;
  heartbeatIntervalMs?: number;
};

/**
 * Socket.IO transport for session presence and server snapshots.
 * Playback/provider integration is deliberately separate from this transport.
 */
export class AudioRealtimeClient {
  private socket?: Socket;
  private sessionId?: string;
  private heartbeatTimer?: ReturnType<typeof setInterval>;
  private connectionState: AudioConnectionState = 'disconnected';
  private connectionGeneration = 0;
  private readonly heartbeatIntervalMs: number;

  constructor(private readonly options: AudioRealtimeOptions = {}) {
    const interval = options.heartbeatIntervalMs ?? 15_000;
    this.heartbeatIntervalMs = Number.isSafeInteger(interval) && interval >= 5_000 && interval <= 30_000
      ? interval
      : 15_000;
  }

  private setState(state: AudioConnectionState) {
    if (this.connectionState === state) return;
    this.connectionState = state;
    this.options.onConnectionState?.(state);
  }

  private emitEvent(name: string, data: unknown) {
    this.options.onEvent?.({ name, data });
  }

  async connect(): Promise<void> {
    if (this.socket?.connected) return;
    if (this.socket) {
      this.socket.connect();
      return;
    }

    const generation = this.connectionGeneration;
    const accessToken = await tokenStore.get();
    // A screen may have switched spaces or unmounted while SecureStore was
    // resolving. Never create a socket for a client that has been disconnected.
    if (generation !== this.connectionGeneration) return;
    if (!accessToken) throw new Error('Debes iniciar sesión para conectarte a Social Audio.');

    this.setState('connecting');
    const origin = new URL(env.apiUrl).origin;
    const socket = io(origin + '/audio', {
      autoConnect: false,
      transports: ['websocket'],
      // Socket.IO invokes this callback again on reconnect, so a refreshed
      // SecureStore access token is used instead of replaying an expired token.
      auth: callback => {
        void tokenStore.get()
          .then(token => callback({ accessToken: token ?? '' }))
          .catch(error => {
            this.options.onError?.(error instanceof Error ? error : new Error('No se pudo leer la sesión.'));
            callback({ accessToken: '' });
          });
      },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1_000,
      reconnectionDelayMax: 15_000,
      timeout: 10_000,
    });
    this.socket = socket;

    socket.on('connect', () => {
      this.setState('connected');
      if (this.sessionId) this.joinOnCurrentConnection();
    });
    socket.on('disconnect', reason => {
      this.stopHeartbeat();
      this.setState(reason === 'io client disconnect' ? 'disconnected' : 'reconnecting');
      this.emitEvent('connection:lost', { reason });
    });
    socket.on('connect_error', error => {
      this.setState('reconnecting');
      this.options.onError?.(error);
    });

    for (const eventName of [
      'audio:snapshot',
      'audio:participant:joined',
      'audio:participant:left',
      'audio:presence:expired',
      'audio:queue:updated',
      'audio:queue:vote-updated',
      'audio:playback:updated',
      'audio:heartbeat:ack',
      'audio:joined',
      'audio:left',
      'audio:error',
    ]) {
      socket.on(eventName, data => {
        this.emitEvent(eventName, data);
        if (eventName === 'audio:joined') this.startHeartbeat();
        if (eventName === 'audio:left') this.stopHeartbeat();
        if (eventName === 'audio:presence:expired') {
          const expiredSessionId = (data as { sessionId?: unknown } | null)?.sessionId;
          if (expiredSessionId === this.sessionId) {
            this.sessionId = undefined;
            this.stopHeartbeat();
          }
        }
        if (eventName === 'audio:error') {
          const code = (data as { code?: unknown } | null)?.code;
          if (code === 'PARTICIPATION_INACTIVE' || code === 'SESSION_ACCESS_DENIED' || code === 'INVALID_SESSION') {
            this.sessionId = undefined;
            this.stopHeartbeat();
          }
        }
      });
    }

    socket.connect();
  }

  join(sessionId: string): void {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)) {
      throw new Error('Identificador de sesión de Audio inválido.');
    }
    this.sessionId = sessionId;
    if (this.socket?.connected) this.joinOnCurrentConnection();
    else void this.connect().catch(error => this.options.onError?.(error instanceof Error ? error : new Error('No se pudo conectar a Social Audio.')));
  }

  private joinOnCurrentConnection() {
    if (!this.socket?.connected || !this.sessionId) return;
    this.stopHeartbeat();
    this.socket.emit('audio:join', { sessionId: this.sessionId });
  }

  leave(): void {
    const socket = this.socket;
    this.sessionId = undefined;
    this.stopHeartbeat();
    if (socket?.connected) socket.emit('audio:leave');
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    if (!this.sessionId || !this.socket?.connected) return;
    this.heartbeatTimer = setInterval(() => {
      if (this.socket?.connected && this.sessionId) this.socket.emit('audio:heartbeat');
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
  }

  disconnect(): void {
    // Invalidate any connect() still waiting for SecureStore before it can
    // create a socket after this client has been torn down.
    this.connectionGeneration += 1;
    this.sessionId = undefined;
    this.stopHeartbeat();
    this.socket?.disconnect();
    this.socket = undefined;
    this.setState('disconnected');
  }

  get state(): AudioConnectionState {
    return this.connectionState;
  }

  get activeSessionId(): string | undefined {
    return this.sessionId;
  }
}
