# LAN bundle inbox

The authenticated LAN transport can now hand a verified portable bundle to a durable
SQLite inbox. The receiver stores the exact bundle in `lan_received_bundles`, keyed by
the transfer UUID, and records its scope, SHA-256 digest, byte length, receive time, and
`STAGED` state.

## Accepted portable bundle

Version 1 accepts only the following top-level fields:

- `protocol: "MOMENTIA-LAN-BUNDLE"`
- `version: 1`
- `scope: { type, id }`, exactly matching the authenticated EVENT, CIRCLE, or ALBUM
- `exportedAt`, a parseable timestamp
- `sections`, containing only `spaces`, `posts`, `timeline`, and `albums`

For EVENT and CIRCLE scopes, the bundle must include exactly one active `spaces` row
whose ID and type match the authorized scope. Every post, timeline entry, and album row
must reference that same `space_id`. For ALBUM scopes, album rows must all reference
the exact authorized `album_id`; unrelated sections are rejected.

The inbox independently recomputes the serialized byte length and SHA-256 digest before
writing. Replaying the same transfer UUID with identical scope and content is idempotent.
Reusing that UUID for different content or another scope fails closed.

## Security boundary

The inbox is deliberately separate from `cached_sync_sections`. A nearby peer's export
is not proof of current server authorization and must not overwrite the server-authorized
snapshot cache. The receiver does not grant membership, merge entities, execute
operations, import media files, or expose staged content to screens. It only persists
the validated bundle for a later schema-aware importer to review and apply after local
membership and conflict policies are defined.

Couple journal ciphertext and key envelopes are not accepted in this portable format.
The 8 MiB transport limit remains in force. A future importer must revalidate scope,
record ownership, membership, deletion state, and duplicate/conflict behavior before
making any staged record visible.
