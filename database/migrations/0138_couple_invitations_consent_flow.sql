BEGIN;

CREATE TABLE couple_invitations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 inviter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 invitee_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 space_name varchar(120) NOT NULL,
 status text NOT NULL DEFAULT 'pending'
   CHECK (status IN ('pending','accepted','rejected','cancelled','expired')),
 expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
 responded_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK (inviter_id <> invitee_id),
 CHECK ((status='pending' AND responded_at IS NULL) OR (status<>'pending' AND responded_at IS NOT NULL))
);
CREATE UNIQUE INDEX couple_invitations_pending_pair_uq
 ON couple_invitations(inviter_id,invitee_id) WHERE status='pending';
CREATE INDEX couple_invitations_inbox_idx
 ON couple_invitations(invitee_id,created_at DESC) WHERE status='pending';
CREATE INDEX couple_invitations_outbox_idx
 ON couple_invitations(inviter_id,created_at DESC);

INSERT INTO schema_migrations(version) VALUES ('0138_couple_invitations_consent_flow');
COMMIT;
