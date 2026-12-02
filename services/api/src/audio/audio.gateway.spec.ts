jest.mock('../auth/oidc-token-verifier.service', () => ({ OidcTokenVerifier: class OidcTokenVerifier {} }));
jest.mock('../auth/oidc-identity.service', () => ({ OidcIdentityService: class OidcIdentityService {} }));
jest.mock('redis', () => ({ createClient: jest.fn() }));
jest.mock('@socket.io/redis-adapter', () => ({ createAdapter: jest.fn(() => ({})) }));

import { AudioGateway } from './audio.gateway';
import { OidcTokenVerifier } from '../auth/oidc-token-verifier.service';
import { OidcIdentityService } from '../auth/oidc-identity.service';
import { AudioService } from './audio.service';
import { createClient } from 'redis';

describe('AudioGateway', () => {
  const verifier = { verifyAccessToken: jest.fn() } as unknown as OidcTokenVerifier;
  const identities = { resolveOrProvision: jest.fn() } as unknown as OidcIdentityService;
  const audio = { getSession: jest.fn(), join: jest.fn(), leave: jest.fn(), heartbeat: jest.fn(), cleanupStaleParticipants: jest.fn(), isActiveParticipant: jest.fn() } as unknown as AudioService;
  let gateway: AudioGateway;

  beforeEach(() => {
    jest.clearAllMocks();
    gateway = new AudioGateway(verifier, identities, audio);
  });

  it('fails production startup when the cross-instance Redis adapter is not configured', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousRedisUrl = process.env.AUDIO_REDIS_URL;
    process.env.NODE_ENV = 'production';
    delete process.env.AUDIO_REDIS_URL;
    try {
      await expect(gateway.afterInit()).rejects.toThrow('AUDIO_REDIS_URL_REQUIRED_IN_PRODUCTION');
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousRedisUrl === undefined) delete process.env.AUDIO_REDIS_URL;
      else process.env.AUDIO_REDIS_URL = previousRedisUrl;
    }
  });

  it('fails production startup and closes both Redis clients when a connection fails', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousRedisUrl = process.env.AUDIO_REDIS_URL;
    const subscriber = {
      on: jest.fn(),
      connect: jest.fn().mockRejectedValue(new Error('redis unavailable')),
      quit: jest.fn().mockResolvedValue(undefined),
    };
    const publisher = {
      on: jest.fn(),
      duplicate: jest.fn().mockReturnValue(subscriber),
      connect: jest.fn().mockResolvedValue(undefined),
      quit: jest.fn().mockResolvedValue(undefined),
    };
    (createClient as jest.Mock).mockReturnValueOnce(publisher);
    process.env.NODE_ENV = 'production';
    process.env.AUDIO_REDIS_URL = 'redis://localhost:6379';
    try {
      await expect(gateway.afterInit()).rejects.toThrow('AUDIO_REDIS_CONNECTION_REQUIRED_IN_PRODUCTION');
      expect(publisher.connect).toHaveBeenCalledTimes(1);
      expect(subscriber.connect).toHaveBeenCalledTimes(1);
      expect(publisher.quit).toHaveBeenCalledTimes(1);
      expect(subscriber.quit).toHaveBeenCalledTimes(1);
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousRedisUrl === undefined) delete process.env.AUDIO_REDIS_URL;
      else process.env.AUDIO_REDIS_URL = previousRedisUrl;
    }
  });


  it('records Redis connect, adapter setup, and graceful disconnect lifecycle metrics', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousRedisUrl = process.env.AUDIO_REDIS_URL;
    const subscriber = {
      on: jest.fn(),
      connect: jest.fn().mockResolvedValue(undefined),
      quit: jest.fn().mockResolvedValue(undefined),
    };
    const publisher = {
      on: jest.fn(),
      duplicate: jest.fn().mockReturnValue(subscriber),
      connect: jest.fn().mockResolvedValue(undefined),
      quit: jest.fn().mockResolvedValue(undefined),
    };
    const metrics = { recordRedisOperation: jest.fn() };
    (createClient as jest.Mock).mockReturnValueOnce(publisher);
    process.env.NODE_ENV = 'test';
    process.env.AUDIO_REDIS_URL = 'redis://localhost:6379';
    gateway = new AudioGateway(verifier, identities, audio, metrics as any);
    gateway.server = { adapter: jest.fn() } as any;

    try {
      await gateway.afterInit();
      expect(metrics.recordRedisOperation).toHaveBeenCalledWith('publisher_connect', 'success', expect.any(Number));
      expect(metrics.recordRedisOperation).toHaveBeenCalledWith('subscriber_connect', 'success', expect.any(Number));
      expect(metrics.recordRedisOperation).toHaveBeenCalledWith('adapter_setup', 'success', expect.any(Number));
      await gateway.onModuleDestroy();
      expect(metrics.recordRedisOperation).toHaveBeenCalledWith('publisher_disconnect', 'success', expect.any(Number));
      expect(metrics.recordRedisOperation).toHaveBeenCalledWith('subscriber_disconnect', 'success', expect.any(Number));
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousRedisUrl === undefined) delete process.env.AUDIO_REDIS_URL;
      else process.env.AUDIO_REDIS_URL = previousRedisUrl;
    }
  });

  it('uses the configured stale timeout when deciding which sockets remain active', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111';
    const socket = { data: { userId: 'user-123' }, leave: jest.fn(), disconnect: jest.fn() };
    (audio.cleanupStaleParticipants as jest.Mock).mockResolvedValue([sessionId]);
    (audio.isActiveParticipant as jest.Mock).mockResolvedValue(true);
    gateway.server = {
      to: jest.fn(() => ({ emit: jest.fn() })),
      in: jest.fn(() => ({ fetchSockets: jest.fn().mockResolvedValue([socket]) })),
    } as any;

    await (gateway as any).expireStaleParticipants(120);

    expect(audio.cleanupStaleParticipants).toHaveBeenCalledWith(120);
    expect(audio.isActiveParticipant).toHaveBeenCalledWith('user-123', sessionId, 120);
    expect(socket.leave).not.toHaveBeenCalled();
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it('disconnects a socket without a handshake access token', async () => {
    const socket = { handshake: { auth: {} }, disconnect: jest.fn(), data: {} } as any;
    await gateway.handleConnection(socket);
    expect(socket.disconnect).toHaveBeenCalledWith(true);
    expect(verifier.verifyAccessToken).not.toHaveBeenCalled();
  });

  it('verifies OIDC and stores the resolved account on the socket', async () => {
    (verifier.verifyAccessToken as jest.Mock).mockResolvedValue({ issuer: 'issuer', subject: 'subject', audience: ['api'] });
    (identities.resolveOrProvision as jest.Mock).mockResolvedValue({ userId: 'user-123', created: false });
    const socket = { handshake: { auth: { accessToken: 'header.payload.signature' } }, disconnect: jest.fn(), data: {} } as any;
    await gateway.handleConnection(socket);
    expect(socket.data.userId).toBe('user-123');
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it('removes all sockets for a user after an authenticated REST leave', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111';
    const ownSocket = { data: { userId: 'user-123', sessionId }, leave: jest.fn().mockResolvedValue(undefined) };
    const otherUserSocket = { data: { userId: 'another-user', sessionId }, leave: jest.fn() };
    const fetchSockets = jest.fn().mockResolvedValue([ownSocket, otherUserSocket]);
    gateway.server = { in: jest.fn(() => ({ fetchSockets })) } as any;

    await gateway.removeUserFromSession('user-123', sessionId);

    expect(ownSocket.leave).toHaveBeenCalledWith(`audio-session:${sessionId}`);
    expect(ownSocket.data.sessionId).toBeUndefined();
    expect(otherUserSocket.leave).not.toHaveBeenCalled();
  });

  it('serializes REST revocation behind a pending socket join', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111';
    let finishJoin!: () => void;
    let signalJoinStarted!: () => void;
    const joinStarted = new Promise<void>(resolve => { signalJoinStarted = resolve; });
    (audio.join as jest.Mock).mockImplementationOnce(() => new Promise<void>(resolve => {
      finishJoin = resolve;
      signalJoinStarted();
    }));
    (audio.getSession as jest.Mock).mockResolvedValueOnce({ id: sessionId, server_version: 6 });
    (audio.isActiveParticipant as jest.Mock).mockResolvedValue(true);
    (audio.leave as jest.Mock).mockResolvedValue({ left: true, sessionEnded: false });
    const socket = {
      data: { userId: 'user-123' },
      join: jest.fn().mockResolvedValue(undefined),
      leave: jest.fn().mockResolvedValue(undefined),
      emit: jest.fn(),
    } as any;
    gateway.server = {
      to: jest.fn(() => ({ emit: jest.fn() })),
      in: jest.fn(() => ({ fetchSockets: jest.fn().mockResolvedValue([socket]) })),
    } as any;

    const joining = gateway.join(socket, { sessionId });
    await joinStarted;
    const revoking = gateway.removeUserFromSession('user-123', sessionId);
    expect(socket.leave).not.toHaveBeenCalled();

    finishJoin();
    await expect(joining).resolves.toEqual({ event: 'audio:joined', data: { sessionId, serverVersion: 6 } });
    await revoking;

    expect(socket.leave).toHaveBeenCalledWith(`audio-session:${sessionId}`);
    expect(socket.data.sessionId).toBeUndefined();
    expect(audio.isActiveParticipant).toHaveBeenLastCalledWith('user-123', sessionId);
    expect(audio.leave).toHaveBeenCalledWith('user-123', sessionId);
  });

  it('keeps participant presence when another socket for the same user remains connected', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111';
    gateway.server = { in: jest.fn(() => ({ fetchSockets: jest.fn().mockResolvedValue([
      { data: { userId: 'user-123' } },
      { data: { userId: 'another-user' } },
    ]) })) } as any;
    const socket = { data: { userId: 'user-123', sessionId }, leave: jest.fn() } as any;
    await gateway.handleDisconnect(socket);
    expect(audio.leave).not.toHaveBeenCalled();
    expect(socket.leave).toHaveBeenCalledWith(`audio-session:${sessionId}`);
  });

  it('marks participation left when the disconnecting socket is the last one for that user', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111';
    gateway.server = { in: jest.fn(() => ({ fetchSockets: jest.fn().mockResolvedValue([
      { data: { userId: 'another-user' } },
    ]) })) } as any;
    (audio.leave as jest.Mock).mockResolvedValueOnce({ left: true });
    (audio.getSession as jest.Mock).mockResolvedValueOnce({ id: sessionId });
    gateway.server = {
      in: jest.fn(() => ({ fetchSockets: jest.fn().mockResolvedValue([{ data: { userId: 'another-user' } }]) })),
      to: jest.fn(() => ({ emit: jest.fn() })),
    } as any;
    const socket = { data: { userId: 'user-123', sessionId }, leave: jest.fn() } as any;
    await gateway.handleDisconnect(socket);
    expect(audio.leave).toHaveBeenCalledWith('user-123', sessionId);
  });

  it('keeps participant presence when a socket explicitly leaves but another socket remains', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111';
    const fetchSockets = jest.fn().mockResolvedValue([{ id: 'other-socket', data: { userId: 'user-123' } }]);
    gateway.server = { in: jest.fn(() => ({ fetchSockets })) } as any;
    const socket = { id: 'leaving-socket', data: { userId: 'user-123', sessionId }, leave: jest.fn() } as any;

    const result = await gateway.leave(socket);

    expect(result).toEqual({ event: 'audio:left', data: { sessionId } });
    expect(socket.leave).toHaveBeenCalledWith(`audio-session:${sessionId}`);
    expect(fetchSockets).toHaveBeenCalledTimes(1);
    expect(audio.leave).not.toHaveBeenCalled();
  });

  it('marks participation left after the final socket explicitly leaves', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111';
    const fetchSockets = jest.fn().mockResolvedValue([]);
    const emit = jest.fn();
    gateway.server = { in: jest.fn(() => ({ fetchSockets })), to: jest.fn(() => ({ emit })) } as any;
    (audio.leave as jest.Mock).mockResolvedValueOnce({ left: true });
    (audio.getSession as jest.Mock).mockResolvedValueOnce({ id: sessionId });
    const socket = { id: 'last-socket', data: { userId: 'user-123', sessionId }, leave: jest.fn() } as any;

    await gateway.leave(socket);

    expect(audio.leave).toHaveBeenCalledWith('user-123', sessionId);
    expect(audio.getSession).toHaveBeenCalledWith('user-123', sessionId);
    expect(emit).toHaveBeenCalledWith('audio:participant:left', { id: sessionId });
  });

  it('does not join a session room when membership lookup fails', async () => {
    (audio.join as jest.Mock).mockResolvedValue({joined:true});
    (audio.getSession as jest.Mock).mockRejectedValue(new Error('not a member'));
    const socket = { data: { userId: 'user-123' }, join: jest.fn(), emit: jest.fn() } as any;
    const result = await gateway.join(socket, { sessionId: '11111111-1111-4111-8111-111111111111' });
    expect(result).toEqual({ event: 'audio:error', data: { code: 'SESSION_ACCESS_DENIED' } });
    expect(socket.join).not.toHaveBeenCalled();
  });

  it('joins only an authorized session and emits its initial snapshot', async () => {
    const snapshot = { id: '11111111-1111-4111-8111-111111111111', server_version: 4 };
    (audio.join as jest.Mock).mockResolvedValue({joined:true});
    (audio.getSession as jest.Mock).mockResolvedValue(snapshot);
    (audio.isActiveParticipant as jest.Mock).mockResolvedValue(true);
    gateway.server = {to:jest.fn(()=>({emit:jest.fn()}))} as any;
    const socket = { data: { userId: 'user-123' }, join: jest.fn(), emit: jest.fn() } as any;
    const result = await gateway.join(socket, { sessionId: snapshot.id });
    expect(audio.join).toHaveBeenCalledWith('user-123',snapshot.id);
    expect(socket.join).toHaveBeenCalledWith(`audio-session:${snapshot.id}`);
    expect(socket.emit).toHaveBeenCalledWith('audio:snapshot', snapshot);
    expect(result).toEqual({ event: 'audio:joined', data: { sessionId: snapshot.id, serverVersion: 4 } });
  });
  it('removes a socket if REST leave ended participation while the socket was joining', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111';
    const emit = jest.fn();
    (audio.join as jest.Mock).mockResolvedValue({ joined: true });
    (audio.getSession as jest.Mock).mockResolvedValue({ id: sessionId, server_version: 5 });
    (audio.isActiveParticipant as jest.Mock).mockResolvedValue(false);
    gateway.server = { to: jest.fn(() => ({ emit })) } as any;
    const socket = {
      data: { userId: 'user-123' },
      join: jest.fn().mockResolvedValue(undefined),
      leave: jest.fn().mockResolvedValue(undefined),
      emit: jest.fn(),
    } as any;

    const result = await gateway.join(socket, { sessionId });

    expect(result).toEqual({ event: 'audio:error', data: { code: 'PARTICIPATION_INACTIVE' } });
    expect(audio.isActiveParticipant).toHaveBeenCalledWith('user-123', sessionId);
    expect(socket.join).toHaveBeenCalledWith(`audio-session:${sessionId}`);
    expect(socket.leave).toHaveBeenCalledWith(`audio-session:${sessionId}`);
    expect(socket.data.sessionId).toBeUndefined();
    expect(emit).not.toHaveBeenCalledWith('audio:participant:joined', expect.anything());
  });

  it('serializes a heartbeat received while the same socket is still joining', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111';
    let finishJoin!: () => void;
    let signalJoinStarted!: () => void;
    const joinStarted = new Promise<void>(resolve => { signalJoinStarted = resolve; });
    (audio.join as jest.Mock).mockImplementationOnce(() => new Promise<void>(resolve => {
      finishJoin = resolve;
      signalJoinStarted();
    }));
    (audio.getSession as jest.Mock).mockResolvedValueOnce({ id: sessionId, server_version: 3 });
    (audio.isActiveParticipant as jest.Mock).mockResolvedValueOnce(true);
    (audio.heartbeat as jest.Mock).mockResolvedValueOnce({ sessionId, heartbeatAt: 'now' });
    gateway.server = { to: jest.fn(() => ({ emit: jest.fn() })) } as any;
    const socket = {
      data: { userId: 'user-123' },
      join: jest.fn().mockResolvedValue(undefined),
      leave: jest.fn().mockResolvedValue(undefined),
      emit: jest.fn(),
      disconnect: jest.fn(),
    } as any;

    const joining = gateway.join(socket, { sessionId });
    const heartbeat = gateway.heartbeat(socket);
    await joinStarted;
    expect(audio.heartbeat).not.toHaveBeenCalled();

    finishJoin();
    await expect(joining).resolves.toEqual({ event: 'audio:joined', data: { sessionId, serverVersion: 3 } });
    await expect(heartbeat).resolves.toEqual({ event: 'audio:heartbeat:ack', data: { sessionId, heartbeatAt: 'now' } });
    expect(audio.heartbeat).toHaveBeenCalledWith('user-123', sessionId);
    expect(socket.data.sessionId).toBe(sessionId);
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it('serializes a leave received while the same socket is still joining', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111';
    let finishJoin!: () => void;
    let signalJoinStarted!: () => void;
    const joinStarted = new Promise<void>(resolve => { signalJoinStarted = resolve; });
    (audio.join as jest.Mock).mockImplementationOnce(() => new Promise<void>(resolve => {
      finishJoin = resolve;
      signalJoinStarted();
    }));
    (audio.getSession as jest.Mock).mockResolvedValueOnce({ id: sessionId, server_version: 2 });
    (audio.isActiveParticipant as jest.Mock).mockResolvedValueOnce(true);
    (audio.leave as jest.Mock).mockResolvedValueOnce({ left: true });
    const emit = jest.fn();
    gateway.server = { to: jest.fn(() => ({ emit })), in: jest.fn(() => ({ fetchSockets: jest.fn().mockResolvedValue([]) })) } as any;
    const socket = {
      data: { userId: 'user-123' },
      join: jest.fn().mockResolvedValue(undefined),
      leave: jest.fn().mockResolvedValue(undefined),
      emit: jest.fn(),
    } as any;

    const joining = gateway.join(socket, { sessionId });
    const leaving = gateway.leave(socket);
    await joinStarted;
    expect(audio.leave).not.toHaveBeenCalled();

    finishJoin();
    await expect(joining).resolves.toEqual({ event: 'audio:joined', data: { sessionId, serverVersion: 2 } });
    await expect(leaving).resolves.toEqual({ event: 'audio:left', data: { sessionId } });
    expect(audio.leave).toHaveBeenCalledWith('user-123', sessionId);
    expect(socket.data.sessionId).toBeUndefined();
  });

});
