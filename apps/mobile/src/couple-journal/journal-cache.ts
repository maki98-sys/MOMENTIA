import { getLocalDatabase } from '../storage/database';

export type CachedEncryptedJournalEntry = {
  id: string;
  author_id: string;
  ciphertext: string;
  nonce: string;
  encryption_version: number;
  key_version: number;
  created_at: string;
  updated_at: string;
};

export async function cacheEncryptedJournalEntries(spaceId: string, entries: CachedEncryptedJournalEntry[]): Promise<void> {
  const db = await getLocalDatabase();
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM couple_journal_entries_cache WHERE space_id=?', [spaceId]);
    for (const entry of entries) {
      await db.runAsync(
        `INSERT INTO couple_journal_entries_cache(
          space_id,entry_id,author_id,ciphertext,nonce,encryption_version,key_version,created_at,updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?)`,
        [spaceId,entry.id,entry.author_id,entry.ciphertext,entry.nonce,entry.encryption_version,
          entry.key_version,entry.created_at,entry.updated_at],
      );
    }
  });
}

export async function getCachedEncryptedJournalEntries(spaceId: string): Promise<CachedEncryptedJournalEntry[]> {
  const db = await getLocalDatabase();
  const rows = await db.getAllAsync<{
    entry_id: string; author_id: string; ciphertext: string; nonce: string;
    encryption_version: number; key_version: number; created_at: string; updated_at: string;
  }>(
    `SELECT entry_id,author_id,ciphertext,nonce,encryption_version,key_version,created_at,updated_at
     FROM couple_journal_entries_cache WHERE space_id=? ORDER BY created_at DESC LIMIT 100`,
    [spaceId],
  );
  return rows.map(row => ({ id:row.entry_id, ...row }));
}

export async function deleteCachedEncryptedJournalEntry(spaceId: string, entryId: string): Promise<void> {
  const db = await getLocalDatabase();
  await db.runAsync('DELETE FROM couple_journal_entries_cache WHERE space_id=? AND entry_id=?',[spaceId,entryId]);
}
