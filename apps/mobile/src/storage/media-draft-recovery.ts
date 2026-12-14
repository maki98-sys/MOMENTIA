export type PendingMediaDraftQuery = {
  sql: string;
  params: Array<string | number>;
};

/**
 * Builds the durable queue query used after app restarts.
 * UPLOADING rows remain eligible: the server-side upload is idempotent by draft_id,
 * so a restarted client can reconcile the same upload instead of creating a new one.
 */
export function buildPendingMediaDraftQuery(
  limit = 50,
  dueOnly = false,
  now = new Date().toISOString(),
): PendingMediaDraftQuery {
  const boundedLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  if (dueOnly) {
    return {
      sql: `SELECT * FROM media_drafts
       WHERE sync_state!='SYNCED' AND COALESCE(is_terminal,0)=0 AND COALESCE(requires_user_approval,0)=0
         AND (next_retry_at IS NULL OR next_retry_at<=?)
       ORDER BY created_at ASC, draft_id ASC LIMIT ?`,
      params: [now, boundedLimit],
    };
  }
  return {
    sql: `SELECT * FROM media_drafts
     WHERE sync_state!='SYNCED' AND COALESCE(is_terminal,0)=0 AND COALESCE(requires_user_approval,0)=0
     ORDER BY created_at ASC, draft_id ASC LIMIT ?`,
    params: [boundedLimit],
  };
}


export function buildPendingAlbumAttachmentQuery(
  limit = 50,
  now = new Date().toISOString(),
): PendingMediaDraftQuery {
  const boundedLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  return {
    sql: `SELECT * FROM media_drafts
     WHERE sync_state='SYNCED' AND album_attach_state='PENDING'
       AND target_space_id IS NOT NULL AND target_album_id IS NOT NULL
       AND remote_media_asset_id IS NOT NULL
       AND (album_attach_retry_at IS NULL OR album_attach_retry_at<=?)
     ORDER BY created_at ASC,draft_id ASC LIMIT ?`,
    params: [now, boundedLimit],
  };
}
