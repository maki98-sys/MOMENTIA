import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { CoupleJournalService } from '../src/couple-journal/couple-journal.service';

describe('Couple journal key rotation and recovery (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for couple journal key-rotation E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const journal = new CoupleJournalService(new DatabaseService(pool));
  let ownerId: string;
  let partnerId: string;
  let spaceId: string;

  const publicKey = (seed: number) => Buffer.alloc(32, seed).toString('base64url');
  const envelope = (seed: number) => ({
    algorithm: 'X25519-HKDF-SHA256-AES256GCM',
    encryptedKey: Buffer.alloc(80, seed).toString('base64'),
    nonce: Buffer.alloc(12, seed).toString('base64'),
  });
  const safetyV1 = '1'.repeat(64);
  const keyFingerprintV1 = '9'.repeat(64);
  const safetyV2 = '2'.repeat(64);
  const keyFingerprintV2 = 'a'.repeat(64);

  beforeEach(async () => {
    ownerId = randomUUID();
    partnerId = randomUUID();
    spaceId = randomUUID();
    const client = await pool.connect();
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO users(id,email_normalized,status)
         VALUES($1,$2,'active'),($3,$4,'active')`,
        [ownerId, `rotation-owner-${ownerId}@momentia.test`, partnerId, `rotation-partner-${partnerId}@momentia.test`],
      );
      await client.query(
        `INSERT INTO spaces(id,type,owner_id,name,visibility,status)
         VALUES($1,'COUPLE',$2,'Couple key rotation E2E','private','active')`,
        [spaceId, ownerId],
      );
      await client.query('INSERT INTO couple_details(space_id) VALUES($1)', [spaceId]);
      await client.query(
        `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
         VALUES($1,$2,'owner','active',now()),($1,$3,'member','active',now())`,
        [spaceId, ownerId, partnerId],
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
    await pool.query('DELETE FROM spaces WHERE id=$1', [spaceId]);
    await pool.query('DELETE FROM user_blocks WHERE blocker_id=ANY($1::uuid[]) OR blocked_id=ANY($1::uuid[])', [[ownerId, partnerId]]);
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[ownerId, partnerId]]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('revokes a compromised device, rotates envelopes, requires both confirmations, and migrates each author entry', async () => {
    const ownerDevice = randomUUID();
    const partnerDevice = randomUUID();
    const compromisedDevice = randomUUID();
    const replacementDevice = randomUUID();

    await journal.registerDeviceKey(spaceId, ownerId, { deviceId: ownerDevice, publicKey: publicKey(1) });
    await journal.registerDeviceKey(spaceId, ownerId, { deviceId: compromisedDevice, publicKey: publicKey(2) });
    await journal.registerDeviceKey(spaceId, partnerId, { deviceId: partnerDevice, publicKey: publicKey(3) });

    for (const [userId, deviceId, seed] of [
      [ownerId, ownerDevice, 11],
      [ownerId, compromisedDevice, 12],
      [partnerId, partnerDevice, 13],
    ] as const) {
      await journal.putDeviceKeyEnvelope(spaceId, ownerId, {
        deviceId, keyOwnerUserId: ownerId, keyVersion: 1, keyFingerprint: keyFingerprintV1, ...envelope(seed),
      });
    }

    const initialFingerprint = await pool.query(
      'SELECT key_owner_user_id,key_fingerprint FROM couple_journal_key_versions WHERE space_id=$1 AND key_version=1',
      [spaceId],
    );
    expect(initialFingerprint.rows).toEqual([{ key_owner_user_id: ownerId, key_fingerprint: keyFingerprintV1 }]);

    await journal.putKeyVerification(spaceId, ownerId, {
      deviceId: ownerDevice, keyVersion: 1, safetyNumber: safetyV1,
    });
    await journal.putKeyVerification(spaceId, partnerId, {
      deviceId: partnerDevice, keyVersion: 1, safetyNumber: safetyV1,
    });

    const first = await journal.create(spaceId, ownerId, {
      ciphertext: Buffer.alloc(32, 21).toString('base64'),
      nonce: Buffer.alloc(12, 21).toString('base64'),
      keyVersion: 1,
    });
    const second = await journal.create(spaceId, partnerId, {
      ciphertext: Buffer.alloc(32, 22).toString('base64'),
      nonce: Buffer.alloc(12, 22).toString('base64'),
      keyVersion: 1,
    });

    await journal.revokeDeviceKey(spaceId, ownerId, compromisedDevice);
    await expect(journal.getDeviceKeyEnvelope(spaceId, ownerId, compromisedDevice, '1'))
      .resolves.toEqual({ envelope: null });

    await journal.putDeviceKeyEnvelope(spaceId, ownerId, {
      deviceId: ownerDevice, keyOwnerUserId: ownerId, keyVersion: 2, keyFingerprint: keyFingerprintV2, ...envelope(31),
    });
    await expect(journal.putDeviceKeyEnvelope(spaceId, ownerId, {
      deviceId: partnerDevice, keyOwnerUserId: ownerId, keyVersion: 2,
      keyFingerprint: 'b'.repeat(64), ...envelope(32),
    })).rejects.toThrow('already bound to different key material');
    await journal.registerDeviceKey(spaceId, ownerId, {
      deviceId: replacementDevice, publicKey: publicKey(4),
    });
    await journal.putDeviceKeyEnvelope(spaceId, ownerId, {
      deviceId: replacementDevice, sourceDeviceId: ownerDevice,
      keyOwnerUserId: ownerId, keyVersion: 1, keyFingerprint: keyFingerprintV1, ...envelope(34),
    });
    await journal.putDeviceKeyEnvelope(spaceId, ownerId, {
      deviceId: partnerDevice, keyOwnerUserId: ownerId, keyVersion: 2,
      keyFingerprint: keyFingerprintV2, ...envelope(32),
    });
    await journal.putDeviceKeyEnvelope(spaceId, ownerId, {
      deviceId: replacementDevice, sourceDeviceId: ownerDevice,
      keyOwnerUserId: ownerId, keyVersion: 2, keyFingerprint: keyFingerprintV2, ...envelope(35),
    });
    await expect(journal.getDeviceKeyEnvelope(spaceId, ownerId, replacementDevice, '1'))
      .resolves.toMatchObject({ envelope: { key_version: 1, key_fingerprint: keyFingerprintV1 } });
    await expect(journal.getDeviceKeyEnvelope(spaceId, ownerId, replacementDevice, '2'))
      .resolves.toMatchObject({ envelope: { key_version: 2, key_fingerprint: keyFingerprintV2 } });
    const fingerprintRecord = await pool.query(
      'SELECT key_owner_user_id,key_fingerprint FROM couple_journal_key_versions WHERE space_id=$1 AND key_version=2',
      [spaceId],
    );
    expect(fingerprintRecord.rows).toEqual([{ key_owner_user_id: ownerId, key_fingerprint: keyFingerprintV2 }]);

    await expect(journal.create(spaceId, ownerId, {
      ciphertext: Buffer.alloc(32, 33).toString('base64'),
      nonce: Buffer.alloc(12, 33).toString('base64'),
      keyVersion: 2,
    })).rejects.toThrow('Both partners must compare and confirm the same journal safety number');

    await journal.putKeyVerification(spaceId, ownerId, {
      deviceId: ownerDevice, keyVersion: 2, safetyNumber: safetyV2,
    });
    await expect(journal.create(spaceId, ownerId, {
      ciphertext: Buffer.alloc(32, 39).toString('base64'),
      nonce: Buffer.alloc(12, 39).toString('base64'),
      keyVersion: 2,
    })).rejects.toThrow('Both partners must compare and confirm the same journal safety number');
    await journal.putKeyVerification(spaceId, partnerId, {
      deviceId: partnerDevice, keyVersion: 2, safetyNumber: safetyV2,
    });

    await journal.update(spaceId, String(first.id), ownerId, {
      ciphertext: Buffer.alloc(32, 41).toString('base64'),
      nonce: Buffer.alloc(12, 41).toString('base64'),
      keyVersion: 2,
    });
    await journal.update(spaceId, String(second.id), partnerId, {
      ciphertext: Buffer.alloc(32, 42).toString('base64'),
      nonce: Buffer.alloc(12, 42).toString('base64'),
      keyVersion: 2,
    });

    const created = await journal.create(spaceId, ownerId, {
      ciphertext: Buffer.alloc(32, 43).toString('base64'),
      nonce: Buffer.alloc(12, 43).toString('base64'),
      keyVersion: 2,
    });
    expect(created).toMatchObject({ key_version: 2 });

    const rows = await journal.list(spaceId, ownerId, 30, ownerDevice);
    expect(rows).toHaveLength(3);
    expect(rows.every(row => row.key_version === 2)).toBe(true);
    const roster = await journal.listDeviceKeys(spaceId, ownerId, '2');
    expect(roster.devices.map(device => device.device_id).sort()).toEqual([ownerDevice, partnerDevice, replacementDevice].sort());
  });
});
