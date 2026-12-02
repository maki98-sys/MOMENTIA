BEGIN;

CREATE TABLE event_invitations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
 inviter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 invitee_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 status text NOT NULL DEFAULT 'pending'
   CHECK (status IN ('pending','accepted','rejected','cancelled','expired')),
 expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
 responded_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK (inviter_id <> invitee_id),
 CHECK ((status='pending' AND responded_at IS NULL) OR (status<>'pending' AND responded_at IS NOT NULL))
);
CREATE UNIQUE INDEX event_invitations_pending_pair_uq
 ON event_invitations(space_id,invitee_id) WHERE status='pending';
CREATE INDEX event_invitations_inbox_idx
 ON event_invitations(invitee_id,created_at DESC) WHERE status='pending';
CREATE INDEX event_invitations_outbox_idx
 ON event_invitations(space_id,inviter_id,created_at DESC);

INSERT INTO schema_migrations(version) VALUES ('0139_event_invitations');
COMMIT;
