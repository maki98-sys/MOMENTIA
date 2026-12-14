BEGIN;

CREATE TABLE couple_journal_device_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id uuid NOT NULL,
  public_key bytea NOT NULL CHECK (octet_length(public_key)=32),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE(space_id,user_id,device_id),
  UNIQUE(space_id,device_id)
);
CREATE INDEX couple_journal_device_keys_member_idx
  ON couple_journal_device_keys(space_id,user_id,created_at)
  WHERE revoked_at IS NULL;

CREATE TABLE couple_space_device_key_envelopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL,
  key_version integer NOT NULL CHECK (key_version>0),
  algorithm text NOT NULL CHECK (algorithm='X25519-HKDF-SHA256-AES256GCM'),
  encrypted_key bytea NOT NULL CHECK (octet_length(encrypted_key) BETWEEN 80 AND 4096),
  nonce bytea NOT NULL CHECK (octet_length(nonce)=12),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(space_id,user_id,device_id,key_version),
  FOREIGN KEY(space_id,user_id,device_id)
    REFERENCES couple_journal_device_keys(space_id,user_id,device_id) ON DELETE CASCADE
);
CREATE INDEX couple_space_device_key_envelopes_member_idx
  ON couple_space_device_key_envelopes(space_id,user_id,key_version DESC);
CREATE TRIGGER couple_space_device_key_envelopes_updated_at
  BEFORE UPDATE ON couple_space_device_key_envelopes
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO schema_migrations(version) VALUES ('0141_couple_journal_device_keys');
COMMIT;
