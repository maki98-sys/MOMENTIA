BEGIN;

ALTER TABLE audio_sessions
  ADD COLUMN playback_updated_at timestamptz NOT NULL DEFAULT now();

-- Existing sessions use their last known update as a safe initial baseline.
UPDATE audio_sessions
SET playback_updated_at = updated_at
WHERE updated_at IS NOT NULL;

-- Queue, vote, participant and heartbeat updates must never reset the playback clock.
CREATE OR REPLACE FUNCTION momentia_set_audio_playback_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.playback_updated_at := COALESCE(NEW.playback_updated_at, now());
  ELSIF (NEW.playback_state, NEW.position_ms, NEW.current_item_id)
        IS DISTINCT FROM
        (OLD.playback_state, OLD.position_ms, OLD.current_item_id) THEN
    NEW.playback_updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER audio_sessions_playback_clock_trg
BEFORE INSERT OR UPDATE ON audio_sessions
FOR EACH ROW
EXECUTE FUNCTION momentia_set_audio_playback_updated_at();

INSERT INTO schema_migrations(version) VALUES ('0140_audio_playback_clock');
COMMIT;
