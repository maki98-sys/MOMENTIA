import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { SyncService } from '../src/sync/sync.service';

describe('Offline circle join requests (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for offline circle join-request E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 5 });
  const db = new DatabaseService(pool);
  const sync = new SyncService(db);
  let ownerId: string;
  let requesterId: string;
  let spaceId: string;

  beforeEach(async () => {
    const client = await pool.connect();
    await client.query('BEGIN');
    try {
    ownerId = randomUUID();
    requesterId = randomUUID();
    spaceId = randomUUID();
    await client.query(
      `INSERT INTO users(id,email_normalized,status)
       VALUES($1,$2,'active'),($3,$4,'active')`,
      [ownerId,`offline-circle-owner-${ownerId}@momentia.test`,
       requesterId,`offline-circle-requester-${requesterId}@momentia.test`],
    );
    await client.query(
      `INSERT INTO spaces(id,type,owner_id,name,visibility,status)
       VALUES($1,'CIRCLE',$2,'Offline join request E2E','public','active')`,
      [spaceId,ownerId],
    );
    await client.query(
      "INSERT INTO circle_details(space_id,description,join_policy) VALUES($1,'Offline requests','approval')",
      [spaceId],
    );
    await client.query(
      "INSERT INTO space_memberships(space_id,user_id,role,state,joined_at) VALUES($1,$2,'owner','active',now())",
      [spaceId,ownerId],
    );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  afterEach(async () => {
    await pool.query('DELETE FROM spaces WHERE id=$1',[spaceId]);
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[ownerId,requesterId]]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('creates and cancels a circle join request through idempotent offline sync operations', async () => {
    const createOperationId = randomUUID();
    const created = await sync.push(requesterId,{operations:[{
      operationId:createOperationId,
      type:'circle.join_request.create',
      payload:{spaceId},
    }]});
    expect(created).toMatchObject({
      accepted:1,rejected:0,
      results:[{operationId:createOperationId,state:'succeeded',result:{
        entityType:'circle_join_request',space_id:spaceId,requester_id:requesterId,status:'pending',
      }}],
    });
    const requestId = String((created.results[0] as any).result.id);

    const replay = await sync.push(requesterId,{operations:[{
      operationId:createOperationId,
      type:'circle.join_request.create',
      payload:{spaceId},
    }]});
    expect(replay.results[0]).toMatchObject({state:'succeeded',replayed:true});

    const cancelOperationId = randomUUID();
    const cancelled = await sync.push(requesterId,{operations:[{
      operationId:cancelOperationId,
      type:'circle.join_request.cancel',
      payload:{spaceId,requestId},
    }]});
    expect(cancelled).toMatchObject({
      accepted:1,rejected:0,
      results:[{operationId:cancelOperationId,state:'succeeded',result:{
        entityType:'circle_join_request',id:requestId,space_id:spaceId,
        requester_id:requesterId,status:'cancelled',
      }}],
    });

    const stored = await pool.query(
      'SELECT status FROM space_join_requests WHERE id=$1 AND space_id=$2',
      [requestId,spaceId],
    );
    expect(stored.rows).toEqual([{status:'cancelled'}]);
  });

  it('does not let another account cancel a request or create a request for an invite-only circle', async () => {
    const operationId = randomUUID();
    const created = await sync.push(requesterId,{operations:[{
      operationId,type:'circle.join_request.create',payload:{spaceId},
    }]});
    const requestId = String((created.results[0] as any).result.id);
    const otherId = randomUUID();
    await pool.query(
      "INSERT INTO users(id,email_normalized,status) VALUES($1,$2,'active')",
      [otherId,`offline-circle-other-${otherId}@momentia.test`],
    );

    const rejected = await sync.push(otherId,{operations:[{
      operationId:randomUUID(),type:'circle.join_request.cancel',payload:{spaceId,requestId},
    }]});
    expect(rejected).toMatchObject({accepted:0,rejected:1});
    await pool.query("UPDATE circle_details SET join_policy='invite' WHERE space_id=$1",[spaceId]);
    const notAllowed = await sync.push(otherId,{operations:[{
      operationId:randomUUID(),type:'circle.join_request.create',payload:{spaceId},
    }]});
    expect(notAllowed).toMatchObject({accepted:0,rejected:1});

    await pool.query('DELETE FROM users WHERE id=$1',[otherId]);
  });

  it('approves a pending request offline only as an authorized moderator and grants membership', async () => {
    const created=await sync.push(requesterId,{operations:[{
      operationId:randomUUID(),type:'circle.join_request.create',payload:{spaceId},
    }]});
    const requestId=String((created.results[0] as any).result.id);
    const outsiderId=randomUUID();
    await pool.query("INSERT INTO users(id,email_normalized,status) VALUES($1,$2,'active')",
      [outsiderId,`offline-circle-outsider-${outsiderId}@momentia.test`]);
    const denied=await sync.push(outsiderId,{operations:[{
      operationId:randomUUID(),type:'circle.join_request.respond',payload:{spaceId,requestId,decision:'approve'},
    }]});
    expect(denied).toMatchObject({accepted:0,rejected:1});
    const approved=await sync.push(ownerId,{operations:[{
      operationId:randomUUID(),type:'circle.join_request.respond',payload:{spaceId,requestId,decision:'approve'},
    }]});
    expect(approved).toMatchObject({accepted:1,rejected:0,results:[{state:'succeeded',result:{
      entityType:'circle_join_request',id:requestId,status:'approved',reviewed_by:ownerId,
    }}]});
    const membership=await pool.query('SELECT role,state FROM space_memberships WHERE space_id=$1 AND user_id=$2',[spaceId,requesterId]);
    expect(membership.rows).toEqual([{role:'member',state:'active'}]);
    const audit=await pool.query('SELECT action FROM space_audit_events WHERE space_id=$1 AND resource_id=$2',[spaceId,requestId]);
    expect(audit.rows).toEqual([{action:'circle.join_request_approved'}]);
    await pool.query('DELETE FROM users WHERE id=$1',[outsiderId]);
  });

  it('rejects a pending request offline without granting membership', async () => {
    const created=await sync.push(requesterId,{operations:[{
      operationId:randomUUID(),type:'circle.join_request.create',payload:{spaceId},
    }]});
    const requestId=String((created.results[0] as any).result.id);
    const rejected=await sync.push(ownerId,{operations:[{
      operationId:randomUUID(),type:'circle.join_request.respond',payload:{spaceId,requestId,decision:'reject'},
    }]});
    expect(rejected).toMatchObject({accepted:1,rejected:0,results:[{state:'succeeded',result:{
      entityType:'circle_join_request',id:requestId,status:'rejected',reviewed_by:ownerId,
    }}]});
    const membership=await pool.query('SELECT id FROM space_memberships WHERE space_id=$1 AND user_id=$2',[spaceId,requesterId]);
    expect(membership.rows).toHaveLength(0);
    const audit=await pool.query('SELECT action FROM space_audit_events WHERE space_id=$1 AND resource_id=$2',[spaceId,requestId]);
    expect(audit.rows).toEqual([{action:'circle.join_request_rejected'}]);
  });

});
