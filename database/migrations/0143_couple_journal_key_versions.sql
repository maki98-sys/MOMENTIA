BEGIN;

CREATE TABLE couple_journal_key_versions (
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  key_version integer NOT NULL CHECK (key_version > 1),
  key_owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  key_fingerprint char(64) NOT NULL CHECK (key_fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(space_id,key_version)
);

INSERT INTO schema_migrations(version) VALUES ('0143_couple_journal_key_versions');
COMMIT;
