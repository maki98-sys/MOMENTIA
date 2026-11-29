jest.mock('jose', () => ({
  SignJWT: class {
    setProtectedHeader() { return this; }
    setIssuer() { return this; }
    setAudience() { return this; }
    setSubject() { return this; }
    setIssuedAt() { return this; }
    setExpirationTime() { return this; }
    async sign() { return 'mock.signed.access.token'; }
  },
  jwtVerify: jest.fn(),
}));

import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../src/database/database.service';
import { OidcIdentityService } from '../src/auth/oidc-identity.service';
import { DeviceSessionService } from '../src/auth/device-session.service';
import { SessionTokenService } from '../src/auth/session-token.service';
import { ProfileService } from '../src/profile/profile.service';
import { SpacesService } from '../src/spaces/spaces.service';
import { InvitationsService } from '../src/invitations/invitations.service';
import { MembershipsService } from '../src/memberships/memberships.service';
import { JoinRequestsService } from '../src/memberships/join-requests.service';

describe('Shared foundations lifecycle (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for shared foundations E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 8 });
  const database = new DatabaseService(pool);
  const identities = new OidcIdentityService(database);
  const devices = new DeviceSessionService(database);
  const sessionTokens = new SessionTokenService(
    database,
    new ConfigService({ MOMENTIA_SESSION_SECRET: 'momentia-shared-foundations-e2e-secret'.padEnd(64, 'x') }),
  );
  const profiles = new ProfileService(database);
  const spaces = new SpacesService(database);
  const invitations = new InvitationsService(database);
  const memberships = new MembershipsService(database);
  const joinRequests = new JoinRequestsService(database);

  const provider = 'https://shared-foundations-e2e.momentia.test/';
  const createdUserIds: string[] = [];
  let ownerId: string;
  let inviteeId: string;
  let outsiderId: string;
  let createdSpaceIds: string[] = [];

  async function provision(label: string): Promise<string> {
    const subject = randomUUID();
    const result = await identities.resolveOrProvision({
      issuer: provider,
      subject,
      audience: ['momentia-api'],
      email: `${label}-${randomUUID()}@shared-foundations.test`,
      emailVerified: true,
    });
    createdUserIds.push(result.userId);
    return result.userId;
  }

  beforeEach(async () => {
    createdSpaceIds = [];
    ownerId = await provision('owner');
    inviteeId = await provision('invitee');
    outsiderId = await provision('outsider');
  });

  afterEach(async () => {
    if (createdSpaceIds.length) {
      await pool.query('DELETE FROM spaces WHERE id=ANY($1::uuid[])', [createdSpaceIds]);
    }
    if (createdUserIds.length) {
      await pool.query(
        'DELETE FROM user_audit_events WHERE actor_id=ANY($1::uuid[]) OR subject_user_id=ANY($1::uuid[])',
        [createdUserIds],
      );
      // Device-delete triggers append sync changes; remove those rows before deleting users.
      await pool.query('DELETE FROM devices WHERE user_id=ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM sync_change_log WHERE user_id=ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM auth_identities WHERE user_id=ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [createdUserIds]);
      createdUserIds.length = 0;
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  async function createEvent() {
    const input = spaces.validateCreateInput({
      type: 'EVENT',
      name: 'Shared foundations E2E',
      visibility: 'private',
      timezone: 'America/Guayaquil',
      startsAt: '2026-12-20T18:00:00-05:00',
      endsAt: '2026-12-20T22:00:00-05:00',
    });
    const created = await spaces.create(ownerId, input) as unknown as { id: string };
    createdSpaceIds.push(created.id);
    return created.id;
  }

  it('provisions accounts, protects profiles, creates an event and accepts an invitation into a shared membership', async () => {
    const ownerAccount = await profiles.getMe(ownerId);
    expect(ownerAccount.status).toBe('active');
    expect(ownerAccount.profile?.visibility).toBe('private');

    await expect(profiles.getPublicProfile(inviteeId, ownerId))
      .rejects.toThrow('Profile not found.');

    await profiles.updateMyProfile(ownerId, {
      displayName: 'Event Host',
      bio: 'Shared memories',
      visibility: 'public',
    });
    expect((await profiles.getPublicProfile(inviteeId, ownerId)).displayName).toBe('Event Host');

    const device = await devices.registerDevice(ownerId, {
      deviceKey: randomUUID(),
      platform: 'android',
    });
    const session = await sessionTokens.create(ownerId, device.id);
    const jose = jest.requireMock('jose') as { jwtVerify: jest.Mock };
    jose.jwtVerify.mockResolvedValue({
      payload: { sub: ownerId, sid: session.sessionId, typ: 'access' },
    });
    expect(await sessionTokens.verifyAccessToken(session.accessToken)).toMatchObject({
      userId: ownerId,
      sessionId: session.sessionId,
    });
    await devices.revokeDevice(ownerId, device.id);
    await expect(sessionTokens.verifyAccessToken(session.accessToken))
      .rejects.toThrow('MOMENTIA session is revoked or expired.');

    const spaceId = await createEvent();
    const invitationInput = invitations.validateCreateInput({
      role: 'member',
      expiresInDays: 7,
      maxUses: 1,
    });
    const invitation = await invitations.create(ownerId, spaceId, invitationInput);
    const preview = await invitations.preview(invitation.token);
    expect(preview.invitation).toMatchObject({
      space_id: spaceId,
      type: 'EVENT',
      name: 'Shared foundations E2E',
      role: 'member',
    });

    const accepted = await invitations.accept(inviteeId, invitation.token);
    expect(accepted).toEqual({
      spaceId,
      role: 'member',
      membership: 'active',
    });

    const inviteeSpace = await spaces.getMine(inviteeId, spaceId);
    expect(inviteeSpace).toMatchObject({ id: spaceId, type: 'EVENT', role: 'member' });

    const visibleMembers = await memberships.list(inviteeId, spaceId);
    expect(visibleMembers.map((member: { user_id: string }) => member.user_id).sort())
      .toEqual([ownerId, inviteeId].sort());

    await expect(spaces.getMine(outsiderId, spaceId)).rejects.toThrow('Space was not found.');
    await expect(invitations.accept(outsiderId, invitation.token))
      .rejects.toThrow('Invitation is invalid or unavailable.');

    const storedInvitation = await pool.query(
      'SELECT uses FROM space_invitations WHERE id=$1',
      [invitation.id],
    );
    expect(storedInvitation.rows[0].uses).toBe(1);
  });

  it('serializes concurrent acceptance of a single-use invitation across two accounts', async () => {
    const spaceId = await createEvent();
    const invitation = await invitations.create(ownerId, spaceId, {
      role: 'guest',
      expiresInDays: 7,
      maxUses: 1,
    });

    const results = await Promise.allSettled([
      invitations.accept(inviteeId, invitation.token),
      invitations.accept(outsiderId, invitation.token),
    ]);

    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);

    const storedInvitation = await pool.query(
      'SELECT uses FROM space_invitations WHERE id=$1',
      [invitation.id],
    );
    expect(storedInvitation.rows[0].uses).toBe(1);

    const activeMembers = await pool.query(
      `SELECT user_id,role FROM space_memberships
       WHERE space_id=$1 AND state='active' ORDER BY user_id`,
      [spaceId],
    );
    expect(activeMembers.rows).toHaveLength(2);
    expect(activeMembers.rows[0].role === 'owner' || activeMembers.rows[1].role === 'owner').toBe(true);
    expect(activeMembers.rows.some((member: { role: string }) => member.role === 'guest')).toBe(true);
  });
  it('enforces owner-only admin promotion and revokes access after member removal', async () => {
    const spaceId = await createEvent();
    const invitation = await invitations.create(ownerId, spaceId, {
      role: 'member',
      expiresInDays: 7,
      maxUses: 2,
    });
    await invitations.accept(inviteeId, invitation.token);
    await invitations.accept(outsiderId, invitation.token);

    await expect(memberships.changeRole(inviteeId, spaceId, outsiderId, 'admin'))
      .rejects.toThrow('Member not found or permission denied.');

    const promoted = await memberships.changeRole(ownerId, spaceId, inviteeId, 'admin');
    expect(promoted).toMatchObject({ user_id: inviteeId, role: 'admin', state: 'active' });

    await expect(memberships.changeRole(inviteeId, spaceId, outsiderId, 'admin'))
      .rejects.toThrow('Member not found or permission denied.');
    await expect(memberships.changeRole(inviteeId, spaceId, ownerId, 'member'))
      .rejects.toThrow('Member not found or permission denied.');

    const removed = await memberships.remove(ownerId, spaceId, outsiderId);
    expect(removed).toMatchObject({ user_id: outsiderId, state: 'removed' });
    await expect(spaces.getMine(outsiderId, spaceId)).rejects.toThrow('Space was not found.');
    await expect(memberships.list(outsiderId, spaceId)).rejects.toThrow('Space not found.');
    await expect(memberships.remove(inviteeId, spaceId, ownerId))
      .rejects.toThrow('Member not found or permission denied.');
  });

  it('handles circle join requests through duplicate protection, owner approval and membership activation', async () => {
    const circleInput = spaces.validateCreateInput({
      type: 'CIRCLE',
      name: 'Approval circle E2E',
      visibility: 'public',
      description: 'A circle with moderated entry',
      joinPolicy: 'approval',
    });
    const circle = await spaces.create(ownerId, circleInput) as unknown as { id: string };
    createdSpaceIds.push(circle.id);

    const request = await joinRequests.create(inviteeId, circle.id);
    expect(request).toMatchObject({
      space_id: circle.id,
      requester_id: inviteeId,
      status: 'pending',
    });
    await expect(joinRequests.create(inviteeId, circle.id))
      .rejects.toThrow('A join request is already pending.');

    await expect(joinRequests.list(inviteeId, circle.id))
      .rejects.toThrow('Circle not found or permission denied.');
    const pending = await joinRequests.list(ownerId, circle.id);
    expect(pending.map((item: { id: string }) => item.id)).toEqual([request.id]);

    await expect(joinRequests.review(ownerId, circle.id, request.id, 'invalid' as 'approved' | 'rejected'))
      .rejects.toThrow('Decision must be approved or rejected.');
    expect(await joinRequests.list(ownerId, circle.id)).toHaveLength(1);

    const approved = await joinRequests.review(ownerId, circle.id, request.id, 'approved');
    expect(approved).toMatchObject({
      requestId: request.id,
      spaceId: circle.id,
      requesterId: inviteeId,
      status: 'approved',
    });
    expect(await spaces.getMine(inviteeId, circle.id))
      .toMatchObject({ id: circle.id, role: 'member', join_policy: 'approval' });
    expect(await joinRequests.list(ownerId, circle.id)).toHaveLength(0);
    await expect(joinRequests.review(ownerId, circle.id, request.id, 'rejected'))
      .rejects.toThrow('Join request is no longer pending.');
  });

  it('supports requester cancellation and owner rejection without activating membership', async () => {
    const circleInput = spaces.validateCreateInput({
      type: 'CIRCLE',
      name: 'Join request decisions E2E',
      visibility: 'public',
      joinPolicy: 'approval',
    });
    const circle = await spaces.create(ownerId, circleInput) as unknown as { id: string };
    createdSpaceIds.push(circle.id);

    const first = await joinRequests.create(inviteeId, circle.id);
    await expect(joinRequests.cancel(outsiderId, circle.id, first.id))
      .rejects.toThrow('Pending join request not found.');
    expect(await joinRequests.cancel(inviteeId, circle.id, first.id))
      .toMatchObject({ requestId: first.id, status: 'cancelled' });

    const second = await joinRequests.create(inviteeId, circle.id);
    expect(await joinRequests.review(ownerId, circle.id, second.id, 'rejected'))
      .toMatchObject({ requestId: second.id, status: 'rejected' });
    await expect(spaces.getMine(inviteeId, circle.id)).rejects.toThrow('Space was not found.');
    await expect(joinRequests.cancel(inviteeId, circle.id, second.id))
      .rejects.toThrow('Pending join request not found.');
  });


  it('transfers ownership safely and enforces owner and member leave rules', async () => {
    const spaceId = await createEvent();
    const invitation = await invitations.create(ownerId, spaceId, {
      role: 'member',
      expiresInDays: 7,
      maxUses: 1,
    });
    await invitations.accept(inviteeId, invitation.token);

    await expect(memberships.leave(ownerId, spaceId))
      .rejects.toThrow('Owner transfer is required before leaving, or membership is inactive.');

    const transfer = await memberships.transferOwnership(ownerId, spaceId, inviteeId);
    expect(transfer).toEqual({ spaceId, previousOwnerId: ownerId, ownerId: inviteeId });

    const roles = await pool.query(
      'SELECT user_id, role, state FROM space_memberships WHERE space_id=$1 ORDER BY user_id',
      [spaceId],
    );
    expect(roles.rows).toHaveLength(2);
    expect(roles.rows.find((row: { user_id: string }) => row.user_id === ownerId))
      .toMatchObject({ role: 'admin', state: 'active' });
    expect(roles.rows.find((row: { user_id: string }) => row.user_id === inviteeId))
      .toMatchObject({ role: 'owner', state: 'active' });

    await expect(memberships.leave(inviteeId, spaceId))
      .rejects.toThrow('Owner transfer is required before leaving, or membership is inactive.');

    expect(await memberships.leave(ownerId, spaceId))
      .toMatchObject({ user_id: ownerId, state: 'left' });
    await expect(spaces.getMine(ownerId, spaceId)).rejects.toThrow('Space was not found.');
    expect(await spaces.getMine(inviteeId, spaceId)).toMatchObject({ id: spaceId, role: 'owner' });
  });

  it('rejects invitation roles that could grant elevated privileges', async () => {
    expect(() => invitations.validateCreateInput({ role: 'admin' }))
      .toThrow('Invitations can only grant member or guest access.');
    expect(() => invitations.validateCreateInput({ role: 'owner' }))
      .toThrow('Invitations can only grant member or guest access.');
  });


  it('enforces invitation expiry, use limits and manager-only invitation permissions', async () => {
    const spaceId = await createEvent();
    const singleUse = await invitations.create(ownerId, spaceId, {
      role: 'member',
      expiresInDays: 7,
      maxUses: 1,
    });

    await invitations.accept(inviteeId, singleUse.token);
    await expect(invitations.preview(singleUse.token))
      .rejects.toThrow('Invitation is invalid or unavailable.');
    await expect(invitations.accept(outsiderId, singleUse.token))
      .rejects.toThrow('Invitation is invalid or unavailable.');

    const expired = await invitations.create(ownerId, spaceId, {
      role: 'guest',
      expiresInDays: 7,
      maxUses: 2,
    });
    await pool.query(
      'UPDATE space_invitations SET created_at=now()-interval \'2 minutes\', expires_at=now()-interval \'1 minute\' WHERE id=$1',
      [expired.id],
    );
    await expect(invitations.preview(expired.token))
      .rejects.toThrow('Invitation is invalid or unavailable.');
    await expect(invitations.accept(outsiderId, expired.token))
      .rejects.toThrow('Invitation is invalid or unavailable.');

    await expect(invitations.create(inviteeId, spaceId, {
      role: 'guest',
      expiresInDays: 7,
      maxUses: 1,
    })).rejects.toThrow('Space was not found or invitation permission is missing.');
    await expect(invitations.revoke(outsiderId, spaceId, expired.id))
      .rejects.toThrow('Invitation was not found or cannot be revoked.');
    expect(await invitations.list(outsiderId, spaceId)).toHaveLength(0);
    expect(await invitations.list(ownerId, spaceId)).toHaveLength(2);
  });

  it('prevents banned members from rejoining through an invitation', async () => {
    const spaceId = await createEvent();
    const invitation = await invitations.create(ownerId, spaceId, {
      role: 'member',
      expiresInDays: 7,
      maxUses: 2,
    });
    await pool.query(
      `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at,left_at)
       VALUES($1,$2,'member','banned',now(),now())`,
      [spaceId, inviteeId],
    );

    await expect(invitations.accept(inviteeId, invitation.token))
      .rejects.toThrow('A banned member cannot rejoin using an invitation.');
    const stored = await pool.query(
      'SELECT uses FROM space_invitations WHERE id=$1',
      [invitation.id],
    );
    expect(stored.rows[0].uses).toBe(0);
  });

  it('blocks banned users from requesting or receiving circle approval', async () => {
    const circleInput = spaces.validateCreateInput({
      type: 'CIRCLE',
      name: 'Banned join request E2E',
      visibility: 'public',
      joinPolicy: 'approval',
    });
    const circle = await spaces.create(ownerId, circleInput) as unknown as { id: string };
    createdSpaceIds.push(circle.id);

    await pool.query(
      `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at,left_at)
       VALUES($1,$2,'member','banned',now(),now())`,
      [circle.id, inviteeId],
    );
    await expect(joinRequests.create(inviteeId, circle.id))
      .rejects.toThrow('Banned members cannot request access.');

    await pool.query(
      'DELETE FROM space_memberships WHERE space_id=$1 AND user_id=$2',
      [circle.id, inviteeId],
    );
    const request = await joinRequests.create(inviteeId, circle.id);
    await pool.query(
      `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at,left_at)
       VALUES($1,$2,'member','banned',now(),now())`,
      [circle.id, inviteeId],
    );

    await expect(joinRequests.review(ownerId, circle.id, request.id, 'approved'))
      .rejects.toThrow('Banned members cannot be approved.');
    const stored = await pool.query(
      'SELECT status FROM space_join_requests WHERE id=$1',
      [request.id],
    );
    expect(stored.rows[0].status).toBe('pending');
  });

  it('allows a former non-banned member to rejoin through a valid invitation', async () => {
    const spaceId = await createEvent();
    const invitation = await invitations.create(ownerId, spaceId, {
      role: 'member',
      expiresInDays: 7,
      maxUses: 2,
    });
    await invitations.accept(inviteeId, invitation.token);
    expect(await memberships.leave(inviteeId, spaceId))
      .toMatchObject({ user_id: inviteeId, state: 'left' });

    expect(await invitations.accept(inviteeId, invitation.token))
      .toEqual({ spaceId, role: 'member', membership: 'active' });
    const membership = await pool.query(
      'SELECT state,role FROM space_memberships WHERE space_id=$1 AND user_id=$2',
      [spaceId, inviteeId],
    );
    expect(membership.rows[0]).toEqual({ state: 'active', role: 'member' });
  });

  it('revokes invitations and prevents preview or acceptance afterward', async () => {
    const spaceId = await createEvent();
    const invitation = await invitations.create(ownerId, spaceId, {
      role: 'guest',
      expiresInDays: 7,
      maxUses: 2,
    });
    expect(await invitations.revoke(ownerId, spaceId, invitation.id))
      .toMatchObject({ id: invitation.id, space_id: spaceId });
    await expect(invitations.preview(invitation.token))
      .rejects.toThrow('Invitation is invalid or unavailable.');
    await expect(invitations.accept(inviteeId, invitation.token))
      .rejects.toThrow('Invitation is invalid or unavailable.');
    const stored = await pool.query(
      'SELECT revoked_at,uses FROM space_invitations WHERE id=$1',
      [invitation.id],
    );
    expect(stored.rows[0].revoked_at).toBeTruthy();
    expect(stored.rows[0].uses).toBe(0);
  });

});
