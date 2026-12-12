import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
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
    return this.db.transaction(async client=>{
      // Block/unblock and membership authorization changes share this lock.
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization',0))");
      const result=await client.query(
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
    });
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
           WHERE space_id=$1 AND user_id=$2 AND state IN ('invited','left','removed')`,[spaceId,userId]);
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
         WHERE i.id=$1 AND i.space_id=$2 AND i.status='pending'
           AND s.id=i.space_id AND s.type='EVENT' AND s.status='active'
           AND sm.space_id=s.id AND sm.user_id=$3 AND sm.state='active' AND sm.role IN ('owner','admin')
           AND (i.inviter_id=$3 OR sm.role IN ('owner','admin'))
         RETURNING i.id,i.status`,[invitationId,spaceId,userId]);
      if(!result.rowCount) throw new NotFoundException('Pending invitation not found.');
      await client.query(
        `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id)
         VALUES($1,$2,'event.invitation_cancelled','event_invitation',$3)`,[spaceId,userId,invitationId]);
      return result.rows[0];
    });
  }

  async createLink(creatorId:string,spaceId:string,input:unknown) {
    if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Invite link options are required.');
    const body=input as Record<string,unknown>;
    if(Object.keys(body).some(k=>!['expiresInHours','maxUses','role'].includes(k))) throw new BadRequestException('Unsupported invite link options.');
    const expiresInHours=body.expiresInHours??168;
    const maxUses=body.maxUses??50;
    const role=body.role??'member';
    if(!Number.isInteger(expiresInHours)||Number(expiresInHours)<1||Number(expiresInHours)>720) throw new BadRequestException('expiresInHours must be between 1 and 720.');
    if(!Number.isInteger(maxUses)||Number(maxUses)<1||Number(maxUses)>500) throw new BadRequestException('maxUses must be between 1 and 500.');
    if(role!=='member'&&role!=='guest') throw new BadRequestException('Invite links can grant only member or guest access.');
    const token=randomBytes(32).toString('base64url');
    const tokenHash=createHash('sha256').update(token).digest('hex');
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization',0))");
      const event=await client.query(
        `SELECT s.id FROM spaces s
         JOIN space_memberships sm ON sm.space_id=s.id AND sm.user_id=$2 AND sm.state='active' AND sm.role IN ('owner','admin')
         JOIN users creator ON creator.id=sm.user_id AND creator.status='active'
         WHERE s.id=$1 AND s.type='EVENT' AND s.status='active' FOR UPDATE OF s,sm`,
        [spaceId,creatorId]);
      if(!event.rowCount) throw new NotFoundException('Event not found.');
      const result=await client.query(
        `INSERT INTO space_invitations(space_id,created_by,token_hash,role,expires_at,max_uses,approval_required)
         VALUES($1,$2,$3,$4,now()+($5::int*interval '1 hour'),$6,false)
         RETURNING id,space_id,role,expires_at,max_uses,uses,created_at`,
        [spaceId,creatorId,tokenHash,role,expiresInHours,maxUses]);
      await client.query(
        `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id,metadata)
         VALUES($1,$2,'event.invite_link_created','space_invitation',$3,jsonb_build_object('role',$4::text,'maxUses',$5::integer,'expiresInHours',$6::integer))`,
        [spaceId,creatorId,result.rows[0].id,role,maxUses,expiresInHours]);
      // The raw token is returned exactly once; only its SHA-256 digest is persisted.
      return {...result.rows[0],token};
    });
  }

  async listLinks(userId:string,spaceId:string) {
    return this.db.transaction(async client=>{
      // Keep authorization stable while invite-link metadata is read.
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization',0))");
      const access=await client.query(
        `SELECT 1 FROM spaces s JOIN space_memberships sm ON sm.space_id=s.id AND sm.user_id=$2
         JOIN users u ON u.id=sm.user_id AND u.status='active'
         WHERE s.id=$1 AND s.type='EVENT' AND s.status IN ('active','archived')
           AND sm.state='active' AND sm.role IN ('owner','admin')`,
        [spaceId,userId]);
      if(!access.rowCount) throw new NotFoundException('Event not found.');
      const result=await client.query(
        `SELECT id,role,expires_at,max_uses,uses,created_at,revoked_at
         FROM space_invitations
         WHERE space_id=$1 AND revoked_at IS NULL AND expires_at>now() AND uses<max_uses
         ORDER BY created_at DESC LIMIT 100`,[spaceId]);
      return result.rows;
    });
  }

  async revokeLink(userId:string,spaceId:string,invitationId:string) {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(invitationId)) throw new BadRequestException('Invite link ID must be a UUID.');
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization',0))");
      const result=await client.query(
        `UPDATE space_invitations i SET revoked_at=now()
         FROM spaces s,space_memberships sm,users u
         WHERE i.id=$1 AND i.space_id=$2 AND i.revoked_at IS NULL
           AND s.id=i.space_id AND s.type='EVENT' AND s.status='active'
           AND sm.space_id=s.id AND sm.user_id=$3 AND sm.state='active'
           AND u.id=$3 AND u.status='active'
           AND (i.created_by=$3 OR sm.role IN ('owner','admin'))
         RETURNING i.id,i.revoked_at`,
        [invitationId,spaceId,userId]);
      if(!result.rowCount) throw new NotFoundException('Active invite link not found.');
      await client.query(
        `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id)
         VALUES($1,$2,'event.invite_link_revoked','space_invitation',$3)`,
        [spaceId,userId,invitationId]);
      return result.rows[0];
    });
  }

  async redeemLink(userId:string,input:unknown) {
    if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Invite token is required.');
    const body=input as Record<string,unknown>;
    if(Object.keys(body).some(k=>k!=='token')||typeof body.token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(body.token)) {
      throw new BadRequestException('A valid invite token is required.');
    }
    const tokenHash=createHash('sha256').update(body.token).digest('hex');
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization',0))");
      const invitation=await client.query(
        `SELECT i.id,i.space_id,i.created_by,i.role,s.owner_id
         FROM space_invitations i
         JOIN spaces s ON s.id=i.space_id AND s.type='EVENT' AND s.status='active'
         JOIN space_memberships creator_membership ON creator_membership.space_id=s.id
           AND creator_membership.user_id=i.created_by AND creator_membership.state='active'
           AND creator_membership.role IN ('owner','admin')
         JOIN users creator ON creator.id=i.created_by AND creator.status='active'
         WHERE i.token_hash=$1 AND i.revoked_at IS NULL AND i.expires_at>now() AND i.uses<i.max_uses
         FOR UPDATE OF i,s`,
        [tokenHash]);
      if(!invitation.rowCount) throw new NotFoundException('Invite link is invalid or no longer available.');
      const link=invitation.rows[0] as Record<string,unknown>;
      const account=await client.query("SELECT id FROM users WHERE id=$1 AND status='active' FOR SHARE",[userId]);
      if(!account.rowCount) throw new NotFoundException('Invite link is invalid or no longer available.');
      const blocked=await client.query(
        `SELECT 1 FROM user_blocks WHERE
          (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)
          OR (blocker_id=$1 AND blocked_id=$3) OR (blocker_id=$3 AND blocked_id=$1)`,
        [userId,String(link.created_by),String(link.owner_id)]);
      if(blocked.rowCount) throw new NotFoundException('Invite link is invalid or no longer available.');
      const membership=await client.query(
        'SELECT state FROM space_memberships WHERE space_id=$1 AND user_id=$2 FOR UPDATE',
        [link.space_id,userId]);
      if(membership.rowCount&&membership.rows[0].state==='banned') throw new NotFoundException('Invite link is invalid or no longer available.');
      if(membership.rowCount&&membership.rows[0].state==='active') throw new BadRequestException('You are already a member of this event.');
      if(membership.rowCount) {
        await client.query(
          `UPDATE space_memberships SET role=$3,state='active',joined_at=now(),left_at=NULL
           WHERE space_id=$1 AND user_id=$2 AND state IN ('invited','left','removed')`,
          [link.space_id,userId,link.role]);
      } else {
        await client.query(
          `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
           VALUES($1,$2,$3,'active',now())`,
          [link.space_id,userId,link.role]);
      }
      const used=await client.query(
        `UPDATE space_invitations SET uses=uses+1
         WHERE id=$1 AND revoked_at IS NULL AND expires_at>now() AND uses<max_uses
         RETURNING uses,max_uses`,[link.id]);
      if(!used.rowCount) throw new NotFoundException('Invite link is invalid or no longer available.');
      await client.query(
        `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id,metadata)
         VALUES($1,$2,'event.invite_link_redeemed','space_invitation',$3,jsonb_build_object('role',$4::text,'uses',$5::integer))`,
        [link.space_id,userId,link.id,link.role,used.rows[0].uses]);
      return {spaceId:link.space_id,role:link.role,uses:used.rows[0].uses,maxUses:used.rows[0].max_uses};
    });
  }

}
