BEGIN;

CREATE TABLE couple_journal_key_verifications (
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_version integer NOT NULL CHECK (key_version>0),
  safety_number char(64) NOT NULL CHECK (safety_number ~ '^[0-9a-f]{64}$'),
  verified_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(space_id,user_id,key_version)
);
CREATE INDEX couple_journal_key_verifications_version_idx
  ON couple_journal_key_verifications(space_id,key_version,safety_number,user_id);

INSERT INTO schema_migrations(version) VALUES ('0142_couple_journal_key_verifications');
COMMIT;
