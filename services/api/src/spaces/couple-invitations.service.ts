import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class CoupleInvitationsService {
  constructor(private readonly db: DatabaseService) {}

  async create(inviterId: string, input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Invitation data is required.');
    const body=input as Record<string,unknown>;
    if (Object.keys(body).some(k=>!['inviteeUserId','name'].includes(k))) throw new BadRequestException('Unsupported invitation fields.');
    const inviteeId=typeof body.inviteeUserId==='string'?body.inviteeUserId:'';
    const name=typeof body.name==='string'?body.name.trim():'';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(inviteeId) || inviteeId===inviterId) {
      throw new BadRequestException('A different valid invitee account is required.');
    }
    if (!name || name.length>120) throw new BadRequestException('name must contain 1 to 120 characters.');
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization',0))");
      const accounts=await client.query(
        `SELECT id FROM users WHERE id=ANY($1::uuid[]) AND status='active' FOR SHARE`,
        [[inviterId,inviteeId]]);
      if(accounts.rowCount!==2) throw new NotFoundException('An active account was not found.');
      const blocked=await client.query(
        `SELECT 1 FROM user_blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)`,
        [inviterId,inviteeId]);
      if(blocked.rowCount) throw new ForbiddenException('This invitation cannot be sent.');
      await client.query(
        `UPDATE couple_invitations SET status='expired',responded_at=now()
         WHERE inviter_id=$1 AND invitee_id=$2 AND status='pending' AND expires_at<=now()`,
        [inviterId,inviteeId]);
      const existing=await client.query(
        `SELECT id FROM couple_invitations WHERE inviter_id=$1 AND invitee_id=$2 AND status='pending' AND expires_at>now() FOR UPDATE`,
        [inviterId,inviteeId]);
      if(existing.rowCount) throw new BadRequestException('A pending invitation already exists.');
      const result=await client.query(
        `INSERT INTO couple_invitations(inviter_id,invitee_id,space_name)
         VALUES($1,$2,$3) RETURNING id,invitee_id,space_name,status,expires_at,created_at`,
        [inviterId,inviteeId,name]);
      return result.rows[0];
    });
  }

  async listInbox(userId:string) {
    const result=await this.db.query(
      `SELECT i.id,i.inviter_id,p.display_name AS inviter_name,i.space_name,i.expires_at,i.created_at
       FROM couple_invitations i JOIN users u ON u.id=i.inviter_id AND u.status='active'
       LEFT JOIN user_profiles p ON p.user_id=i.inviter_id
       WHERE i.invitee_id=$1 AND i.status='pending' AND i.expires_at>now()
         AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE
           (b.blocker_id=$1 AND b.blocked_id=i.inviter_id) OR (b.blocker_id=i.inviter_id AND b.blocked_id=$1))
       ORDER BY i.created_at DESC LIMIT 50`,[userId]);
    return result.rows;
  }

  async respond(userId:string, invitationId:string, decision:unknown) {
    if(decision!=='accept'&&decision!=='reject') throw new BadRequestException('decision must be accept or reject.');
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(invitationId)) throw new BadRequestException('Invitation ID must be a UUID.');
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization',0))");
      const found=await client.query(
        `SELECT id,inviter_id,invitee_id,space_name,status,expires_at
         FROM couple_invitations WHERE id=$1 AND invitee_id=$2 FOR UPDATE`,
        [invitationId,userId]);
      if(!found.rowCount) throw new NotFoundException('Invitation not found.');
      const invitation=found.rows[0] as Record<string,unknown>;
      if(invitation.status!=='pending') throw new BadRequestException('Invitation has already been answered.');
      if(new Date(String(invitation.expires_at)).getTime()<=Date.now()) {
        await client.query(`UPDATE couple_invitations SET status='expired',responded_at=now() WHERE id=$1`,[invitationId]);
        return {invitationId,status:'expired'};
      }
      const inviterId=String(invitation.inviter_id);
      const inviter=await client.query(`SELECT id FROM users WHERE id=$1 AND status='active' FOR SHARE`,[inviterId]);
      if(!inviter.rowCount) throw new NotFoundException('Invitation is no longer available.');
      const blocked=await client.query(
        `SELECT 1 FROM user_blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)`,
        [userId,inviterId]);
      if(blocked.rowCount) throw new NotFoundException('Invitation not found.');
      if(decision==='reject') {
        await client.query(`UPDATE couple_invitations SET status='rejected',responded_at=now() WHERE id=$1`,[invitationId]);
        return {invitationId,status:'rejected'};
      }
      const plan=await client.query(
        `SELECT COALESCE((p.features->>'max_spaces')::integer,5) max_spaces,p.features
         FROM subscription_plans p LEFT JOIN LATERAL (
           SELECT us.plan_id FROM user_subscriptions us WHERE us.user_id=$1
             AND us.status IN ('trialing','active','past_due')
             AND (us.current_period_end IS NULL OR us.current_period_end>now())
           ORDER BY CASE us.status WHEN 'active' THEN 0 WHEN 'trialing' THEN 1 ELSE 2 END,us.created_at DESC LIMIT 1
         ) s ON s.plan_id=p.id
         WHERE p.id=COALESCE(s.plan_id,(SELECT id FROM subscription_plans WHERE code='free'))`,
        [inviterId]);
      if(!plan.rowCount) throw new BadRequestException('The inviter plan could not be resolved.');
      if(plan.rows[0].features?.couple_journal===false) throw new BadRequestException('Couple spaces are not included in the inviter plan.');
      const count=await client.query(`SELECT count(*)::int total FROM spaces WHERE owner_id=$1 AND status IN ('active','archived')`,[inviterId]);
      if(Number(count.rows[0].total)>=Number(plan.rows[0].max_spaces)) throw new BadRequestException('The inviter has reached the space limit.');
      const created=await client.query(
        `INSERT INTO spaces(type,owner_id,name,visibility) VALUES('COUPLE',$1,$2,'private')
         RETURNING id,type,name,visibility,status,owner_id,created_at`,
        [inviterId,invitation.space_name]);
      const space=created.rows[0] as Record<string,unknown>, spaceId=String(space.id);
      await client.query(
        `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
         VALUES($1,$2,'owner','active',now()),($1,$3,'member','active',now())`,
        [spaceId,inviterId,userId]);
      await client.query(`INSERT INTO couple_details(space_id) VALUES($1)`,[spaceId]);
      await client.query(
        `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id,metadata)
         VALUES($1,$2,'couple.created','space',$1,jsonb_build_object('acceptedBy',$3::text))`,
        [spaceId,inviterId,userId]);
      await client.query(`UPDATE couple_invitations SET status='accepted',responded_at=now() WHERE id=$1`,[invitationId]);
      return {...space,memberCount:2};
    });
  }

  async cancel(userId:string, invitationId:string) {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(invitationId)) throw new BadRequestException('Invitation ID must be a UUID.');
    const result=await this.db.query(
      `UPDATE couple_invitations SET status='cancelled',responded_at=now()
       WHERE id=$1 AND inviter_id=$2 AND status='pending' RETURNING id,status`,
      [invitationId,userId]);
    if(!result.rowCount) throw new NotFoundException('Pending invitation not found.');
    return result.rows[0];
  }
}
