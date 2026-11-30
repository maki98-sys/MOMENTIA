import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class CircleJoinRequestsService {
  constructor(private readonly db: DatabaseService) {}

  async create(userId: string, spaceId: string) {
    return this.db.transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization', 0))");
      const account = await client.query("SELECT 1 FROM users WHERE id=$1 AND status='active'", [userId]);
      if (!account.rowCount) throw new NotFoundException('Circle not found.');
      const circle = await client.query(
        `SELECT s.id,c.join_policy FROM spaces s
         JOIN circle_details c ON c.space_id=s.id
         WHERE s.id=$1 AND s.type='CIRCLE' AND s.status='active' AND s.visibility IN ('public','unlisted')`,
        [spaceId],
      );
      if (!circle.rowCount) throw new NotFoundException('Circle not found.');
      if (circle.rows[0].join_policy !== 'approval') {
        throw new BadRequestException('This circle does not accept join requests.');
      }
      const membership = await client.query(
        'SELECT state FROM space_memberships WHERE space_id=$1 AND user_id=$2 FOR UPDATE',
        [spaceId, userId],
      );
      if (membership.rowCount && membership.rows[0].state === 'active') {
        throw new BadRequestException('You are already a member of this circle.');
      }
      if (membership.rowCount && membership.rows[0].state === 'banned') {
        throw new NotFoundException('Circle not found.');
      }
      const blocked = await client.query(
        `SELECT 1 FROM space_memberships sm
         JOIN user_blocks b ON
           (b.blocker_id=$1 AND b.blocked_id=sm.user_id) OR
           (b.blocker_id=sm.user_id AND b.blocked_id=$1)
         WHERE sm.space_id=$2 AND sm.state='active' LIMIT 1`,
        [userId, spaceId],
      );
      if (blocked.rowCount) throw new NotFoundException('Circle not found.');
      const existing = await client.query(
        `SELECT id,status FROM space_join_requests
         WHERE space_id=$1 AND requester_id=$2 AND status='pending' FOR UPDATE`,
        [spaceId, userId],
      );
      if (existing.rowCount) throw new BadRequestException('A join request is already pending.');
      const created = await client.query(
        `INSERT INTO space_join_requests(space_id,requester_id)
         VALUES($1,$2) RETURNING id,space_id,requester_id,status,created_at`,
        [spaceId, userId],
      );
      return created.rows[0];
    });
  }

  async list(userId: string, spaceId: string) {
    return this.db.transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
      const access = await client.query(
        `SELECT sm.role FROM spaces s
         JOIN circle_details c ON c.space_id=s.id
         JOIN space_memberships sm ON sm.space_id=s.id AND sm.user_id=$1 AND sm.state='active'
         WHERE s.id=$2 AND s.type='CIRCLE' AND s.status='active'
           AND sm.role IN ('owner','admin','moderator')`,
        [userId, spaceId],
      );
      if (!access.rowCount) throw new NotFoundException('Circle not found.');
      const result = await client.query(
        `SELECT r.id,r.requester_id,up.display_name,r.status,r.created_at
         FROM space_join_requests r
         JOIN users u ON u.id=r.requester_id AND u.status='active'
         LEFT JOIN user_profiles up ON up.user_id=r.requester_id
         WHERE r.space_id=$1 AND r.status='pending'
           AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE
             (b.blocker_id=$2 AND b.blocked_id=r.requester_id) OR
             (b.blocker_id=r.requester_id AND b.blocked_id=$2))
         ORDER BY r.created_at ASC,r.id ASC`,
        [spaceId, userId],
      );
      return result.rows;
    });
  }

  async respond(userId: string, spaceId: string, requestId: string, decision: unknown) {
    if (decision !== 'approve' && decision !== 'reject') {
      throw new BadRequestException('decision must be approve or reject.');
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
      throw new BadRequestException('requestId must be a UUID.');
    }
    return this.db.transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization', 0))");
      const access = await client.query(
        `SELECT sm.role FROM spaces s
         JOIN circle_details c ON c.space_id=s.id
         JOIN space_memberships sm ON sm.space_id=s.id AND sm.user_id=$1 AND sm.state='active'
         WHERE s.id=$2 AND s.type='CIRCLE' AND s.status='active'
           AND sm.role IN ('owner','admin','moderator') FOR UPDATE OF s,sm`,
        [userId, spaceId],
      );
      if (!access.rowCount) throw new NotFoundException('Circle not found.');
      const request = await client.query(
        `SELECT id,requester_id,status FROM space_join_requests
         WHERE id=$1 AND space_id=$2 FOR UPDATE`,
        [requestId, spaceId],
      );
      if (!request.rowCount || request.rows[0].status !== 'pending') {
        throw new NotFoundException('Pending join request not found.');
      }
      const requesterId = String(request.rows[0].requester_id);
      if (decision === 'approve') {
        const account = await client.query("SELECT 1 FROM users WHERE id=$1 AND status='active'", [requesterId]);
        if (!account.rowCount) throw new BadRequestException('The requester account is no longer active.');
        const blocked = await client.query(
          `SELECT 1 FROM space_memberships sm JOIN user_blocks b ON
             (b.blocker_id=$1 AND b.blocked_id=sm.user_id) OR
             (b.blocker_id=sm.user_id AND b.blocked_id=$1)
           WHERE sm.space_id=$2 AND sm.state='active' LIMIT 1`,
          [requesterId, spaceId],
        );
        if (blocked.rowCount) throw new BadRequestException('A block relationship prevents this membership.');
        const membership = await client.query(
          'SELECT state FROM space_memberships WHERE space_id=$1 AND user_id=$2 FOR UPDATE',
          [spaceId, requesterId],
        );
        if (membership.rowCount && membership.rows[0].state === 'banned') {
          throw new BadRequestException('A banned account cannot join this circle.');
        }
        if (membership.rowCount && membership.rows[0].state === 'active') {
          throw new BadRequestException('The requester is already a member.');
        }
        if (membership.rowCount) {
          await client.query(
            `UPDATE space_memberships SET role='member',state='active',joined_at=now(),left_at=NULL
             WHERE space_id=$1 AND user_id=$2 AND state IN ('left','removed')`,
            [spaceId, requesterId],
          );
        } else {
          await client.query(
            `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
             VALUES($1,$2,'member','active',now())`,
            [spaceId, requesterId],
          );
        }
      }
      const updated = await client.query(
        `UPDATE space_join_requests SET status=$3,reviewed_by=$4,reviewed_at=now(),updated_at=now()
         WHERE id=$1 AND space_id=$2 AND status='pending'
         RETURNING id,space_id,requester_id,status,reviewed_by,reviewed_at`,
        [requestId, spaceId, decision === 'approve' ? 'approved' : 'rejected', userId],
      );
      await client.query(
        `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id,metadata)
         VALUES($1,$2,$3,'space_join_request',$4,jsonb_build_object('requesterId',$5::uuid))`,
        [spaceId, userId, decision === 'approve' ? 'circle.join_request_approved' : 'circle.join_request_rejected', requestId, requesterId],
      );
      return updated.rows[0];
    });
  }

  async cancel(userId: string, spaceId: string, requestId: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
      throw new BadRequestException('requestId must be a UUID.');
    }
    return this.db.transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization', 0))");
      const result = await client.query(
        `UPDATE space_join_requests r SET status='cancelled',reviewed_at=now(),updated_at=now()
         FROM spaces s,users u
         WHERE r.id=$1 AND r.space_id=$2 AND r.requester_id=$3 AND r.status='pending'
           AND s.id=r.space_id AND s.type='CIRCLE' AND s.status='active'
           AND u.id=$3 AND u.status='active'
         RETURNING r.id,r.space_id,r.requester_id,r.status`,
        [requestId, spaceId, userId],
      );
      if (!result.rowCount) throw new NotFoundException('Pending join request not found.');
      return result.rows[0];
    });
  }
}
