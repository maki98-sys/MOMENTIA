import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class EventInvitationsService {
  constructor(private readonly db: DatabaseService) {}

  async create(inviterId:string,spaceId:string,input:unknown) {
    if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Invitation data is required.');
    const body=input as Record<string,unknown>;
    if(Object.keys(body).some(k=>k!=='inviteeUserId')) throw new BadRequestException('Unsupported invitation fields.');
    const inviteeId=typeof body.inviteeUserId==='string'?body.inviteeUserId:'';
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(inviteeId)||inviteeId===inviterId) {
      throw new BadRequestException('A different valid invitee account is required.');
    }
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization',0))");
      const event=await client.query(
        `SELECT s.id FROM spaces s
         JOIN space_memberships sm ON sm.space_id=s.id AND sm.user_id=$2 AND sm.state='active'
         WHERE s.id=$1 AND s.type='EVENT' AND s.status='active' AND sm.role IN ('owner','admin') FOR UPDATE OF s,sm`,
        [spaceId,inviterId]);
      if(!event.rowCount) throw new NotFoundException('Event not found.');
      const accounts=await client.query("SELECT id FROM users WHERE id=ANY($1::uuid[]) AND status='active' FOR SHARE",[[inviterId,inviteeId]]);
      if(accounts.rowCount!==2) throw new NotFoundException('An active account was not found.');
      const blocked=await client.query(
        `SELECT 1 FROM user_blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)`,
        [inviterId,inviteeId]);
      if(blocked.rowCount) throw new ForbiddenException('This invitation cannot be sent.');
      const membership=await client.query('SELECT state FROM space_memberships WHERE space_id=$1 AND user_id=$2 FOR UPDATE',[spaceId,inviteeId]);
      if(membership.rowCount&&membership.rows[0].state==='active') throw new BadRequestException('This account is already a member of the event.');
      if(membership.rowCount&&membership.rows[0].state==='banned') throw new NotFoundException('Event not found.');
      await client.query(
        `UPDATE event_invitations SET status='expired',responded_at=now()
         WHERE space_id=$1 AND invitee_id=$2 AND status='pending' AND expires_at<=now()`,[spaceId,inviteeId]);
      const existing=await client.query(
        `SELECT id FROM event_invitations WHERE space_id=$1 AND invitee_id=$2 AND status='pending' AND expires_at>now() FOR UPDATE`,
        [spaceId,inviteeId]);
      if(existing.rowCount) throw new BadRequestException('A pending invitation already exists.');
      const result=await client.query(
        `INSERT INTO event_invitations(space_id,inviter_id,invitee_id)
         VALUES($1,$2,$3) RETURNING id,space_id,invitee_id,status,expires_at,created_at`,
        [spaceId,inviterId,inviteeId]);
      await client.query(
        `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id)
         VALUES($1,$2,'event.invitation_created','event_invitation',$3)`,
        [spaceId,inviterId,result.rows[0].id]);
      return result.rows[0];
    });
  }

  async listInbox(userId:string) {
    const result=await this.db.query(
      `SELECT i.id,i.space_id,s.name AS event_name,i.inviter_id,p.display_name AS inviter_name,i.expires_at,i.created_at
       FROM event_invitations i
       JOIN spaces s ON s.id=i.space_id AND s.type='EVENT' AND s.status='active'
       JOIN users inviter ON inviter.id=i.inviter_id AND inviter.status='active'
       LEFT JOIN user_profiles p ON p.user_id=i.inviter_id
       WHERE i.invitee_id=$1 AND i.status='pending' AND i.expires_at>now()
         AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE
           (b.blocker_id=$1 AND b.blocked_id=i.inviter_id) OR (b.blocker_id=i.inviter_id AND b.blocked_id=$1))
       ORDER BY i.created_at DESC LIMIT 50`,[userId]);
    return result.rows;
  }

  async respond(userId:string,invitationId:string,decision:unknown) {
    if(decision!=='accept'&&decision!=='reject') throw new BadRequestException('decision must be accept or reject.');
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(invitationId)) throw new BadRequestException('Invitation ID must be a UUID.');
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization',0))");
      const found=await client.query(
        `SELECT id,space_id,inviter_id,status,expires_at FROM event_invitations
         WHERE id=$1 AND invitee_id=$2 FOR UPDATE`,[invitationId,userId]);
      if(!found.rowCount) throw new NotFoundException('Invitation not found.');
      const invitation=found.rows[0] as Record<string,unknown>;
      if(invitation.status!=='pending') throw new BadRequestException('Invitation has already been answered.');
      if(new Date(String(invitation.expires_at)).getTime()<=Date.now()) {
        await client.query("UPDATE event_invitations SET status='expired',responded_at=now() WHERE id=$1",[invitationId]);
        return {invitationId,status:'expired'};
      }
      const spaceId=String(invitation.space_id),inviterId=String(invitation.inviter_id);
      const event=await client.query(
        `SELECT s.id FROM spaces s JOIN space_memberships sm ON sm.space_id=s.id AND sm.user_id=$2
           AND sm.state='active' AND sm.role IN ('owner','admin')
         WHERE s.id=$1 AND s.type='EVENT' AND s.status='active' FOR UPDATE OF s,sm`,
        [spaceId,inviterId]);
      if(!event.rowCount) throw new NotFoundException('Invitation is no longer available.');
      const blocked=await client.query(
        `SELECT 1 FROM user_blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)`,
        [userId,inviterId]);
      if(blocked.rowCount) throw new NotFoundException('Invitation not found.');
      const account=await client.query("SELECT 1 FROM users WHERE id=$1 AND status='active' FOR SHARE",[userId]);
      if(!account.rowCount) throw new NotFoundException('Invitation not found.');
      if(decision==='reject') {
        await client.query("UPDATE event_invitations SET status='rejected',responded_at=now() WHERE id=$1",[invitationId]);
        await client.query(
          `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id)
           VALUES($1,$2,'event.invitation_rejected','event_invitation',$3)`,[spaceId,userId,invitationId]);
        return {invitationId,status:'rejected'};
      }
      const membership=await client.query('SELECT state FROM space_memberships WHERE space_id=$1 AND user_id=$2 FOR UPDATE',[spaceId,userId]);
      if(membership.rowCount&&membership.rows[0].state==='banned') throw new NotFoundException('Invitation not found.');
      if(membership.rowCount&&membership.rows[0].state==='active') throw new BadRequestException('You are already a member of this event.');
      if(membership.rowCount) {
        await client.query(
          `UPDATE space_memberships SET role='member',state='active',joined_at=now(),left_at=NULL
           WHERE space_id=$1 AND user_id=$2 AND state IN ('left','removed')`,[spaceId,userId]);
      } else {
        await client.query(
          `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
           VALUES($1,$2,'member','active',now())`,[spaceId,userId]);
      }
      await client.query("UPDATE event_invitations SET status='accepted',responded_at=now() WHERE id=$1",[invitationId]);
      await client.query(
        `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id)
         VALUES($1,$2,'event.invitation_accepted','event_invitation',$3)`,[spaceId,userId,invitationId]);
      return {invitationId,spaceId,status:'accepted'};
    });
  }

  async cancel(userId:string,spaceId:string,invitationId:string) {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(invitationId)) throw new BadRequestException('Invitation ID must be a UUID.');
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization',0))");
      const result=await client.query(
        `UPDATE event_invitations i SET status='cancelled',responded_at=now()
         FROM spaces s,space_memberships sm
         WHERE i.id=$1 AND i.space_id=$2 AND i.inviter_id=$3 AND i.status='pending'
           AND s.id=i.space_id AND s.type='EVENT' AND s.status='active'
           AND sm.space_id=s.id AND sm.user_id=$3 AND sm.state='active' AND sm.role IN ('owner','admin')
         RETURNING i.id,i.status`,[invitationId,spaceId,userId]);
      if(!result.rowCount) throw new NotFoundException('Pending invitation not found.');
      await client.query(
        `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id)
         VALUES($1,$2,'event.invitation_cancelled','event_invitation',$3)`,[spaceId,userId,invitationId]);
      return result.rows[0];
    });
  }
}
