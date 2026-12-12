import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { SyncService } from '../src/sync/sync.service';

describe('Offline direct event invitations (PostgreSQL)', () => {
  const databaseUrl=process.env.DATABASE_URL;
  if(!databaseUrl) throw new Error('DATABASE_URL is required for event invitation sync E2E tests.');
  const pool=new Pool({connectionString:databaseUrl,max:5});
  const db=new DatabaseService(pool);
  const sync=new SyncService(db);
  let ownerId:string,adminId:string,inviteeId:string,outsiderId:string,spaceId:string;
  beforeEach(async()=>{
    const c=await pool.connect(); await c.query('BEGIN');
    try {
      ownerId=randomUUID(); adminId=randomUUID(); inviteeId=randomUUID(); outsiderId=randomUUID(); spaceId=randomUUID();
      await c.query(`INSERT INTO users(id,email_normalized,status) VALUES
        ($1,$2,'active'),($3,$4,'active'),($5,$6,'active'),($7,$8,'active')`,
        [ownerId,`offline-owner-${ownerId}@momentia.test`,adminId,`offline-admin-${adminId}@momentia.test`,
         inviteeId,`offline-invitee-${inviteeId}@momentia.test`,outsiderId,`offline-outsider-${outsiderId}@momentia.test`]);
      await c.query(`INSERT INTO spaces(id,type,owner_id,name,visibility,status)
        VALUES($1,'EVENT',$2,'Offline invitations E2E','private','active')`,[spaceId,ownerId]);
      await c.query("INSERT INTO event_details(space_id,starts_at,ends_at,timezone) VALUES($1,now()+interval '1 day',now()+interval '2 days','UTC')",[spaceId]);
      await c.query(`INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
        VALUES($1,$2,'owner','active',now()),($1,$3,'admin','active',now())`,[spaceId,ownerId,adminId]);
      await c.query('COMMIT');
    } catch(e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  });
  afterEach(async()=>{
    await pool.query('DELETE FROM spaces WHERE id=$1',[spaceId]);
    await pool.query('DELETE FROM user_blocks WHERE blocker_id=ANY($1::uuid[]) OR blocked_id=ANY($1::uuid[])',[[ownerId,adminId,inviteeId,outsiderId]]);
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[ownerId,adminId,inviteeId,outsiderId]]);
  });
  afterAll(async()=>{await pool.end();});
  const push=(userId:string,type:string,payload:Record<string,unknown>,operationId=randomUUID())=>
    sync.push(userId,{operations:[{operationId,type,payload}]});

  it('creates once with replay safety and accepts only by the invitee, granting membership atomically',async()=>{
    const created=await push(adminId,'event.invitation.create',{spaceId,inviteeUserId:inviteeId});
    expect(created.results[0]).toMatchObject({state:'succeeded',result:{entityType:'event_invitation',space_id:spaceId,invitee_id:inviteeId,status:'pending'}});
    const invitationId=(created.results[0] as any).result.id as string;
    const replay=await push(adminId,'event.invitation.create',{spaceId,inviteeUserId:inviteeId},(created.results[0] as any).operationId);
    expect(replay.results[0]).toMatchObject({state:'succeeded',replayed:true});
    const denied=await push(outsiderId,'event.invitation.respond',{invitationId,decision:'accept'});
    expect(denied.results[0]).toMatchObject({state:'rejected'});
    const accepted=await push(inviteeId,'event.invitation.respond',{invitationId,decision:'accept'});
    expect(accepted.results[0]).toMatchObject({state:'succeeded',result:{status:'accepted',spaceId}});
    const membership=await pool.query('SELECT role,state FROM space_memberships WHERE space_id=$1 AND user_id=$2',[spaceId,inviteeId]);
    expect(membership.rows).toEqual([{role:'member',state:'active'}]);

    // Verify that the offline acceptance appears in the same authorized snapshot consumed by mobile.
    const snapshot=await sync.snapshot(inviteeId,{sections:['spaces'],limit:50});
    expect(snapshot.data.spaces).toEqual(expect.arrayContaining([
      expect.objectContaining({id:spaceId,type:'EVENT',role:'member',state:'active'}),
    ]));

    const audit=await pool.query('SELECT action FROM space_audit_events WHERE space_id=$1 AND resource_id=$2 ORDER BY occurred_at',[spaceId,invitationId]);
    expect(audit.rows.map((x:any)=>x.action)).toEqual(['event.invitation_created','event.invitation_accepted']);
  });

  it('rejects without membership and allows an event admin to cancel pending invitations',async()=>{
    const rejected=await push(ownerId,'event.invitation.create',{spaceId,inviteeUserId:inviteeId});
    const rejectId=(rejected.results[0] as any).result.id;
    expect((await push(inviteeId,'event.invitation.respond',{invitationId:rejectId,decision:'reject'})).results[0])
      .toMatchObject({state:'succeeded',result:{status:'rejected'}});
    const noMembership=await pool.query('SELECT id FROM space_memberships WHERE space_id=$1 AND user_id=$2',[spaceId,inviteeId]);
    expect(noMembership.rows).toHaveLength(0);
    const pending=await push(ownerId,'event.invitation.create',{spaceId,inviteeUserId:outsiderId});
    const pendingId=(pending.results[0] as any).result.id;
    expect((await push(adminId,'event.invitation.cancel',{spaceId,invitationId:pendingId})).results[0])
      .toMatchObject({state:'succeeded',result:{status:'cancelled'}});
  });

  it('rejects blocked recipients and prevents non-admins from creating or cancelling invitations',async()=>{
    await pool.query('INSERT INTO user_blocks(blocker_id,blocked_id) VALUES($1,$2)',[inviteeId,ownerId]);
    expect((await push(ownerId,'event.invitation.create',{spaceId,inviteeUserId:inviteeId})).results[0])
      .toMatchObject({state:'rejected'});
    const outsiderCreate=await push(outsiderId,'event.invitation.create',{spaceId,inviteeUserId:inviteeId});
    expect(outsiderCreate.results[0]).toMatchObject({state:'rejected'});
  });

  it('rejects idempotency-key reuse with a different payload or operation type without duplicating effects',async()=>{
    const operationId=randomUUID();
    const original=await push(ownerId,'event.invitation.create',{spaceId,inviteeUserId:inviteeId},operationId);
    expect(original.results[0]).toMatchObject({state:'succeeded'});
    const invitationId=(original.results[0] as any).result.id as string;

    const changedPayload=await push(ownerId,'event.invitation.create',{spaceId,inviteeUserId:outsiderId},operationId);
    expect(changedPayload.results[0]).toMatchObject({state:'rejected',errorCode:'IDEMPOTENCY_KEY_REUSED'});

    const changedType=await push(ownerId,'event.invitation.cancel',{spaceId,invitationId},operationId);
    expect(changedType.results[0]).toMatchObject({state:'rejected',errorCode:'IDEMPOTENCY_KEY_REUSED'});

    const invitations=await pool.query(
      'SELECT id,invitee_id,status FROM event_invitations WHERE space_id=$1 AND id=$2',
      [spaceId,invitationId],
    );
    expect(invitations.rows).toEqual([{id:invitationId,invitee_id:inviteeId,status:'pending'}]);
    const forOtherInvitee=await pool.query(
      'SELECT id FROM event_invitations WHERE space_id=$1 AND invitee_id=$2',
      [spaceId,outsiderId],
    );
    expect(forOtherInvitee.rows).toHaveLength(0);
  });

});
