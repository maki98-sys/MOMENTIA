import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class AlbumsService {
  constructor(private readonly db:DatabaseService) {}

  private validate(input:unknown) {
    if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Album data is required.');
    const v=input as Record<string,unknown>;
    if(Object.keys(v).some(k=>!['name','description','visibility','eventStartsAt','eventEndsAt','sortMode'].includes(k))) throw new BadRequestException('Unsupported album fields.');
    const name=typeof v.name==='string'?v.name.trim():'';
    if(!name||name.length>120) throw new BadRequestException('Album name must contain 1 to 120 characters.');
    const description=v.description??null;
    if(description!==null&&(typeof description!=='string'||description.length>500)) throw new BadRequestException('Invalid album description.');
    const visibility=v.visibility??'members';
    if(!['members','admins'].includes(String(visibility))) throw new BadRequestException('Album visibility must be members or admins.');
    const sortMode=v.sortMode??'added_at';
    if(!['captured_at','uploaded_at','added_at'].includes(String(sortMode))) throw new BadRequestException('sortMode must be captured_at, uploaded_at or added_at.');
    const start=v.eventStartsAt??null,end=v.eventEndsAt??null;
    for(const d of [start,end]) if(d!==null&&(typeof d!=='string'||Number.isNaN(Date.parse(d)))) throw new BadRequestException('Album event dates must be valid ISO date-times.');
    if(start&&end&&Date.parse(String(end))<Date.parse(String(start))) throw new BadRequestException('Event end cannot be earlier than its start.');
    return {name,description:description as string|null,visibility:String(visibility),sortMode:String(sortMode),start:start as string|null,end:end as string|null};
  }

  async create(userId:string,spaceId:string,input:unknown) {
    const v=this.validate(input);
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization', 0))");
      const member=await client.query(`SELECT sm.role FROM space_memberships sm JOIN spaces s ON s.id=sm.space_id AND s.status='active' WHERE sm.space_id=$1 AND sm.user_id=$2 AND sm.state='active'`,[spaceId,userId]);
      if(!member.rowCount||!['owner','admin','moderator'].includes(String(member.rows[0].role))) throw new NotFoundException('Space not found.');
      const result=await client.query(
        `INSERT INTO space_albums(space_id,created_by,name,description,visibility,event_starts_at,event_ends_at,sort_mode)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING id,space_id,created_by,name,description,visibility,event_starts_at,event_ends_at,sort_mode,created_at`,
        [spaceId,userId,v.name,v.description,v.visibility,v.start,v.end,v.sortMode]);
      await client.query(`INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id)
        VALUES($1,$2,'album.created','album',$3)`,[spaceId,userId,result.rows[0].id]);
      return result.rows[0];
    });
  }

  async list(userId:string,spaceId:string) {
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
      const r=await client.query(
        `SELECT a.id,a.space_id,a.created_by,a.name,a.description,a.visibility,a.event_starts_at,a.event_ends_at,a.sort_mode,a.created_at,
          (SELECT count(*)::int FROM space_album_items i
            JOIN users added_by ON added_by.id=i.added_by AND added_by.status='active'
            JOIN media_assets ma ON ma.id=i.media_asset_id AND ma.status='ready'
            JOIN users media_owner ON media_owner.id=ma.owner_id AND media_owner.status='active'
            WHERE i.album_id=a.id AND i.status='active'
              AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE
                (b.blocker_id=$1 AND b.blocked_id=i.added_by)
                OR (b.blocker_id=i.added_by AND b.blocked_id=$1))
              AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE
                (b.blocker_id=$1 AND b.blocked_id=ma.owner_id)
                OR (b.blocker_id=ma.owner_id AND b.blocked_id=$1))) item_count
         FROM space_albums a JOIN spaces s ON s.id=a.space_id AND s.status IN ('active','archived')
         JOIN space_memberships sm ON sm.space_id=a.space_id AND sm.user_id=$1 AND sm.state='active'
         JOIN users viewer ON viewer.id=sm.user_id AND viewer.status='active'
         WHERE a.space_id=$2 AND (a.visibility='members' OR sm.role IN ('owner','admin','moderator'))
         ORDER BY a.created_at DESC`,[userId,spaceId]);
      if(!r.rowCount) {
        const membership=await client.query(
          `SELECT 1 FROM space_memberships sm JOIN spaces s ON s.id=sm.space_id AND s.status IN ('active','archived')
           WHERE sm.space_id=$1 AND sm.user_id=$2 AND sm.state='active'`,
          [spaceId,userId],
        );
        if(!membership.rowCount) throw new NotFoundException('Space not found.');
      }
      return r.rows;
    });
  }

  async listItems(userId:string,spaceId:string,albumId:string,cursor?:string,cursorId?:string,limit=30) {
    const pageSize=Math.min(Math.max(Number(limit)||30,1),100);
    if ((cursor && Number.isNaN(Date.parse(cursor))) || (!!cursor !== !!cursorId)) {
      throw new BadRequestException('Both a valid cursor timestamp and cursorId are required.');
    }
    if (cursorId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cursorId)) {
      throw new BadRequestException('cursorId must be a UUID.');
    }
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
      const access=await client.query(
      `SELECT a.id,a.visibility,a.sort_mode,sm.role FROM space_albums a JOIN spaces s ON s.id=a.space_id AND s.status IN ('active','archived')
       JOIN space_memberships sm ON sm.space_id=a.space_id AND sm.user_id=$1 AND sm.state='active'
       JOIN users viewer ON viewer.id=sm.user_id AND viewer.status='active'
       WHERE a.id=$2 AND a.space_id=$3`,
      [userId,albumId,spaceId]);
    if(!access.rowCount) throw new NotFoundException('Album not found.');
    if(access.rows[0].visibility==='admins'&&!['owner','admin','moderator'].includes(String(access.rows[0].role))) {
      throw new NotFoundException('Album not found.');
    }
      const result=await client.query(
      `SELECT i.id,i.album_id,i.media_asset_id,i.added_by,i.caption,i.occurred_at,i.created_at,
              m.mime_type_detected,m.width,m.height,m.size_bytes,
              mm.captured_at,mm.captured_timezone,mm.uploaded_at,
              CASE a.sort_mode
                WHEN 'captured_at' THEN COALESCE(mm.captured_at,i.occurred_at)
                WHEN 'uploaded_at' THEN COALESCE(mm.uploaded_at,i.created_at)
                ELSE i.created_at
              END AS sort_at
       FROM space_album_items i
       JOIN space_albums a ON a.id=i.album_id
       JOIN media_assets m ON m.id=i.media_asset_id AND m.status='ready'
       LEFT JOIN media_metadata mm ON mm.media_asset_id=m.id
       JOIN users added_by ON added_by.id=i.added_by AND added_by.status='active'
       JOIN users media_owner ON media_owner.id=m.owner_id AND media_owner.status='active'
       WHERE i.album_id=$1 AND i.status='active'
         AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE
           (b.blocker_id=$5 AND b.blocked_id=i.added_by)
           OR (b.blocker_id=i.added_by AND b.blocked_id=$5))
         AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE
           (b.blocker_id=$5 AND b.blocked_id=m.owner_id)
           OR (b.blocker_id=m.owner_id AND b.blocked_id=$5))
         AND ($2::timestamptz IS NULL OR
           ((CASE a.sort_mode
              WHEN 'captured_at' THEN COALESCE(mm.captured_at,i.occurred_at)
              WHEN 'uploaded_at' THEN COALESCE(mm.uploaded_at,i.created_at)
              ELSE i.created_at END),i.id)<($2::timestamptz,$3::uuid))
       ORDER BY sort_at DESC,i.id DESC LIMIT $4`,
      [albumId,cursor??null,cursorId??null,pageSize+1,userId]);
    const hasMore=result.rows.length>pageSize;
    const items=result.rows.slice(0,pageSize);
    const last=items[items.length-1] as Record<string,unknown>|undefined;
      return {
        items,
        nextCursor:hasMore&&last?{createdAt:last.sort_at,id:last.id}:null,
      };
    });
  }

  async addItem(userId:string,spaceId:string,albumId:string,input:unknown) {
    if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Album item data is required.');
    const v=input as Record<string,unknown>;
    if(Object.keys(v).some(k=>!['mediaAssetId','caption','occurredAt'].includes(k))) throw new BadRequestException('Unsupported album item fields.');
    if(typeof v.mediaAssetId!=='string') throw new BadRequestException('mediaAssetId is required.');
    const caption=v.caption??null;
    if(caption!==null&&(typeof caption!=='string'||caption.length>500)) throw new BadRequestException('Caption must be at most 500 characters.');
    const occurred=v.occurredAt??new Date().toISOString();
    if(typeof occurred!=='string'||Number.isNaN(Date.parse(occurred))) throw new BadRequestException('occurredAt must be a valid ISO date-time.');
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization', 0))");
      const album=await client.query(
        `SELECT a.id,a.visibility,sm.role FROM space_albums a
         JOIN spaces s ON s.id=a.space_id AND s.status='active'
         JOIN space_memberships sm ON sm.space_id=a.space_id AND sm.user_id=$1 AND sm.state='active'
         JOIN users viewer ON viewer.id=sm.user_id AND viewer.status='active'
         WHERE a.id=$2 AND a.space_id=$3 FOR UPDATE`,[userId,albumId,spaceId]);
      if(!album.rowCount) throw new NotFoundException('Album not found.');
      // Invited guests may contribute their own media to member-visible albums.
      // Admin-only albums remain restricted to moderators and administrators.
      if(album.rows[0].visibility==='admins'&&!['owner','admin','moderator'].includes(String(album.rows[0].role))) throw new NotFoundException('Album not found.');
      const media=await client.query(`SELECT id FROM media_assets WHERE id=$1 AND owner_id=$2 AND status='ready'`,[v.mediaAssetId,userId]);
      if(!media.rowCount) throw new NotFoundException('Ready media asset not found.');
      const result=await client.query(
        `INSERT INTO space_album_items(album_id,media_asset_id,added_by,caption,occurred_at)
         VALUES($1,$2,$3,$4,$5) ON CONFLICT(album_id,media_asset_id) DO NOTHING
         RETURNING id,album_id,media_asset_id,added_by,caption,occurred_at,created_at`,
        [albumId,v.mediaAssetId,userId,caption,occurred]);
      if(!result.rowCount) {
        // A retried client request may arrive after the first insert committed.
        // Return the existing row so album contribution is safe to retry.
        const existing=await client.query(
          `SELECT id,album_id,media_asset_id,added_by,caption,occurred_at,created_at
           FROM space_album_items WHERE album_id=$1 AND media_asset_id=$2`,
          [albumId,v.mediaAssetId],
        );
        if(!existing.rowCount) throw new BadRequestException('This photo could not be added to the album.');
        return existing.rows[0];
      }
      // Admin-only album media must not be exposed through the space-wide timeline.
      if(album.rows[0].visibility!=='admins') {
        await client.query(
          `INSERT INTO timeline_entries(space_id,media_asset_id,occurred_at,source)
           VALUES($1,$2,$3,'upload')`,[spaceId,v.mediaAssetId,occurred]);
      }
      await client.query(`INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id)
        VALUES($1,$2,'album.item_added','album_item',$3)`,[spaceId,userId,result.rows[0].id]);
      return result.rows[0];
    });
  }

  async removeItem(userId:string,spaceId:string,albumId:string,itemId:string) {
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization', 0))");
      const result=await client.query(
        `SELECT i.id,i.added_by,a.visibility,sm.role FROM space_album_items i
         JOIN space_albums a ON a.id=i.album_id
         JOIN spaces s ON s.id=a.space_id AND s.status='active'
         JOIN space_memberships sm ON sm.space_id=a.space_id AND sm.user_id=$1 AND sm.state='active'
         JOIN users viewer ON viewer.id=sm.user_id AND viewer.status='active'
         WHERE i.id=$2 AND i.album_id=$3 AND a.space_id=$4 AND i.status='active' FOR UPDATE`,
        [userId,itemId,albumId,spaceId]);
      if(!result.rowCount) throw new NotFoundException('Album item not found.');
      const item=result.rows[0];
      const moderator=['owner','admin','moderator'].includes(String(item.role));
      if((item.visibility==='admins'&&!moderator)||(item.added_by!==userId&&!moderator)) throw new NotFoundException('Album item not found.');
      await client.query(`UPDATE space_album_items SET status='removed',removed_at=now() WHERE id=$1`,[itemId]);
      await client.query(`INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id)
        VALUES($1,$2,'album.item_removed','album_item',$3)`,[spaceId,userId,itemId]);
      return {removed:true};
    });
  }

  async updateAlbum(userId:string,spaceId:string,albumId:string,input:unknown) {
    if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Album update data is required.');
    const v=input as Record<string,unknown>;
    const allowed=['name','description','visibility','eventStartsAt','eventEndsAt','sortMode'];
    if(Object.keys(v).length===0||Object.keys(v).some(k=>!allowed.includes(k))) throw new BadRequestException('Album update contains no supported fields or unsupported fields.');
    if(v.name!==undefined&&(typeof v.name!=='string'||!v.name.trim()||v.name.trim().length>120)) throw new BadRequestException('Album name must contain 1 to 120 characters.');
    if(v.description!==undefined&&v.description!==null&&(typeof v.description!=='string'||v.description.length>500)) throw new BadRequestException('Invalid album description.');
    if(v.visibility!==undefined&&!['members','admins'].includes(String(v.visibility))) throw new BadRequestException('Album visibility must be members or admins.');
    if(v.sortMode!==undefined&&!['captured_at','uploaded_at','added_at'].includes(String(v.sortMode))) throw new BadRequestException('Invalid album sort mode.');
    for(const key of ['eventStartsAt','eventEndsAt'] as const) if(v[key]!==undefined&&v[key]!==null&&(typeof v[key]!=='string'||Number.isNaN(Date.parse(v[key] as string)))) throw new BadRequestException(`${key} must be a valid ISO date-time or null.`);
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization', 0))");
      const current=await client.query(
        `SELECT a.name,a.description,a.visibility,a.event_starts_at,a.event_ends_at,a.sort_mode,sm.role
         FROM space_albums a JOIN spaces s ON s.id=a.space_id AND s.status='active'
         JOIN space_memberships sm ON sm.space_id=s.id AND sm.user_id=$1 AND sm.state='active'
         JOIN users viewer ON viewer.id=$1 AND viewer.status='active'
         WHERE a.id=$2 AND a.space_id=$3 FOR UPDATE OF a,s`,
        [userId,albumId,spaceId]);
      if(!current.rowCount||!['owner','admin','moderator'].includes(String(current.rows[0].role))) throw new NotFoundException('Album not found.');
      const row=current.rows[0] as Record<string,unknown>;
      const start=v.eventStartsAt===undefined?row.event_starts_at:v.eventStartsAt;
      const end=v.eventEndsAt===undefined?row.event_ends_at:v.eventEndsAt;
      if(start!==null&&end!==null&&Date.parse(String(end))<Date.parse(String(start))) throw new BadRequestException('Event end cannot be earlier than its start.');
      const updated=await client.query(
        `UPDATE space_albums SET name=$3,description=$4,visibility=$5,event_starts_at=$6,event_ends_at=$7,sort_mode=$8,updated_at=now()
         WHERE id=$1 AND space_id=$2
         RETURNING id,space_id,created_by,name,description,visibility,event_starts_at,event_ends_at,sort_mode,updated_at`,
        [albumId,spaceId,v.name===undefined?row.name:String(v.name).trim(),
         v.description===undefined?row.description:v.description,
         v.visibility===undefined?row.visibility:v.visibility,start,end,
         v.sortMode===undefined?row.sort_mode:v.sortMode]);
      await client.query(
        `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id,metadata)
         VALUES($1,$2,'album.updated','album',$3,$4::jsonb)`,
        [spaceId,userId,albumId,JSON.stringify({fields:Object.keys(v)})]);
      return updated.rows[0];
    });
  }

  async updateItem(userId:string,spaceId:string,albumId:string,itemId:string,input:unknown) {
    if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Album item update data is required.');
    const v=input as Record<string,unknown>;
    if(Object.keys(v).length===0||Object.keys(v).some(k=>!['caption','occurredAt'].includes(k))) throw new BadRequestException('Album item update contains no supported fields or unsupported fields.');
    if(v.caption!==undefined&&v.caption!==null&&(typeof v.caption!=='string'||v.caption.length>500)) throw new BadRequestException('Caption must be at most 500 characters.');
    if(v.occurredAt!==undefined&&(typeof v.occurredAt!=='string'||Number.isNaN(Date.parse(v.occurredAt as string)))) throw new BadRequestException('occurredAt must be a valid ISO date-time.');
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization', 0))");
      const current=await client.query(
        `SELECT i.added_by,i.caption,i.occurred_at,a.visibility,sm.role
         FROM space_album_items i JOIN space_albums a ON a.id=i.album_id
         JOIN spaces s ON s.id=a.space_id AND s.status='active'
         JOIN space_memberships sm ON sm.space_id=s.id AND sm.user_id=$1 AND sm.state='active'
         JOIN users viewer ON viewer.id=$1 AND viewer.status='active'
         WHERE i.id=$2 AND i.album_id=$3 AND a.space_id=$4 AND i.status='active'
         FOR UPDATE OF i,a,s`,
        [userId,itemId,albumId,spaceId]);
      if(!current.rowCount) throw new NotFoundException('Album item not found.');
      const row=current.rows[0] as Record<string,unknown>;
      const moderator=['owner','admin','moderator'].includes(String(row.role));
      if((row.visibility==='admins'&&!moderator)||(row.added_by!==userId&&!moderator)) throw new NotFoundException('Album item not found.');
      const updated=await client.query(
        `UPDATE space_album_items SET caption=$2,occurred_at=$3
         WHERE id=$1 RETURNING id,album_id,media_asset_id,added_by,caption,occurred_at,created_at`,
        [itemId,v.caption===undefined?row.caption:v.caption,
         v.occurredAt===undefined?row.occurred_at:v.occurredAt]);
      await client.query(
        `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id,metadata)
         VALUES($1,$2,'album.item_updated','album_item',$3,$4::jsonb)`,
        [spaceId,userId,itemId,JSON.stringify({fields:Object.keys(v)})]);
      return updated.rows[0];
    });
  }


  /**
   * Personal Digital Album: aggregates only ready media that remains visible
   * through an active membership in the source event/circle/couple album.
   * It deliberately references the original asset and album; it never copies media.
   */
  async listDigitalAlbum(userId: string, limit = 60, cursor?: string, cursorId?: string) {
    const pageSize = Math.min(Math.max(Number(limit) || 60, 1), 100);
    if ((cursor && Number.isNaN(Date.parse(cursor))) || (!!cursor !== !!cursorId)) {
      throw new BadRequestException('Both a valid cursor timestamp and cursorId are required.');
    }
    if (cursorId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cursorId)) {
      throw new BadRequestException('cursorId must be a UUID.');
    }
    return this.db.transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
      const items = await client.query(
        `SELECT i.id AS item_id, ma.id AS media_asset_id, ma.owner_id AS media_owner_id,
                i.added_by, i.caption, i.occurred_at, i.created_at AS added_at,
                ma.mime_type_detected, ma.size_bytes, ma.width, ma.height,
                al.id AS album_id, al.name AS album_name,
                s.id AS event_id, s.name AS event_name, s.type AS event_type,
                s.owner_id AS event_owner_id, s.created_at AS event_created_at,
                ed.starts_at AS event_starts_at, ed.ends_at AS event_ends_at,
                CASE WHEN ma.owner_id = $1 THEN 'sent' ELSE 'received' END AS direction
         FROM space_album_items i
         JOIN space_albums al ON al.id = i.album_id
         JOIN spaces s ON s.id = al.space_id AND s.type = 'EVENT' AND s.status IN ('active','archived')
         JOIN space_memberships sm ON sm.space_id = s.id AND sm.user_id = $1 AND sm.state = 'active'
         JOIN media_assets ma ON ma.id = i.media_asset_id AND ma.status = 'ready'
         JOIN users media_owner ON media_owner.id = ma.owner_id AND media_owner.status = 'active'
         JOIN users item_author ON item_author.id = i.added_by AND item_author.status = 'active'
         LEFT JOIN event_details ed ON ed.space_id = s.id
         WHERE i.status = 'active'
           AND (al.visibility = 'members' OR sm.role IN ('owner','admin','moderator'))
           AND NOT EXISTS (
             SELECT 1 FROM user_blocks b
             WHERE (b.blocker_id = $1 AND b.blocked_id = ma.owner_id)
                OR (b.blocker_id = ma.owner_id AND b.blocked_id = $1)
                OR (b.blocker_id = $1 AND b.blocked_id = i.added_by)
                OR (b.blocker_id = i.added_by AND b.blocked_id = $1)
           )
         AND ($3::timestamptz IS NULL OR (i.created_at,i.id)<($3::timestamptz,$4::uuid))
         ORDER BY i.created_at DESC, i.id DESC
         LIMIT $2`,
        [userId, pageSize + 1, cursor ?? null, cursorId ?? null],
      );
      const hasMore = items.rows.length > pageSize;
      const pageItems = items.rows.slice(0, pageSize);
      const lastItem = pageItems[pageItems.length - 1] as Record<string, unknown> | undefined;
      const events = await client.query(
        `SELECT s.id AS event_id, s.name AS event_name, s.type AS event_type,
                s.owner_id AS event_owner_id, s.created_at AS event_created_at,
                ed.starts_at AS event_starts_at, ed.ends_at AS event_ends_at,
                COUNT(DISTINCT i.id) FILTER (WHERE ma.id IS NOT NULL)::int AS photo_count
         FROM spaces s
         JOIN space_memberships sm ON sm.space_id = s.id AND sm.user_id = $1 AND sm.state = 'active'
         LEFT JOIN event_details ed ON ed.space_id = s.id
         LEFT JOIN space_albums al ON al.space_id = s.id
         LEFT JOIN space_album_items i ON i.album_id = al.id AND i.status = 'active'
         LEFT JOIN media_assets ma ON ma.id = i.media_asset_id AND ma.status = 'ready'
         LEFT JOIN users media_owner ON media_owner.id = ma.owner_id AND media_owner.status = 'active'
         LEFT JOIN users item_author ON item_author.id = i.added_by AND item_author.status = 'active'
         WHERE s.type = 'EVENT' AND s.status IN ('active','archived')
           AND (al.id IS NULL OR al.visibility = 'members' OR sm.role IN ('owner','admin','moderator'))
           AND (i.id IS NULL OR (item_author.id IS NOT NULL AND (ma.id IS NULL OR media_owner.id IS NOT NULL) AND NOT EXISTS (
             SELECT 1 FROM user_blocks b
             WHERE (b.blocker_id = $1 AND b.blocked_id = i.added_by)
                OR (b.blocker_id = i.added_by AND b.blocked_id = $1)
           )))
           AND (ma.id IS NULL OR NOT EXISTS (
             SELECT 1 FROM user_blocks b
             WHERE (b.blocker_id = $1 AND b.blocked_id = ma.owner_id)
                OR (b.blocker_id = ma.owner_id AND b.blocked_id = $1)
           ))
         GROUP BY s.id, s.name, s.type, s.owner_id, s.created_at, ed.starts_at, ed.ends_at
         ORDER BY COALESCE(ed.starts_at, s.created_at) DESC, s.created_at DESC
         LIMIT 100`,
        [userId],
      );
      const total = await client.query(
        `SELECT COUNT(DISTINCT i.id)::int AS total
         FROM space_album_items i
         JOIN space_albums al ON al.id = i.album_id
         JOIN spaces s ON s.id = al.space_id AND s.type = 'EVENT' AND s.status IN ('active','archived')
         JOIN space_memberships sm ON sm.space_id = s.id AND sm.user_id = $1 AND sm.state = 'active'
         JOIN media_assets ma ON ma.id = i.media_asset_id AND ma.status = 'ready'
         JOIN users media_owner ON media_owner.id = ma.owner_id AND media_owner.status = 'active'
         JOIN users item_author ON item_author.id = i.added_by AND item_author.status = 'active'
         WHERE i.status = 'active'
           AND (al.visibility = 'members' OR sm.role IN ('owner','admin','moderator'))
           AND NOT EXISTS (SELECT 1 FROM user_blocks b
             WHERE (b.blocker_id = $1 AND b.blocked_id = ma.owner_id)
                OR (b.blocker_id = ma.owner_id AND b.blocked_id = $1)
                OR (b.blocker_id = $1 AND b.blocked_id = i.added_by)
                OR (b.blocker_id = i.added_by AND b.blocked_id = $1))`,
        [userId],
      );
      return {
        items: pageItems,
        events: events.rows,
        total: Number(total.rows[0]?.total ?? 0),
        limit: pageSize,
        nextCursor: hasMore && lastItem ? { addedAt: lastItem.added_at, id: lastItem.item_id } : null,
      };
    });
  }

}
