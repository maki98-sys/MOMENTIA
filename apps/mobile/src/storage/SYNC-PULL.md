# Mobile pull and authorized snapshot cache

The mobile client reads its durable change cursor from SQLite and requests
`GET /sync/pull` in pages of at most 500 change records. The change log intentionally
contains no entity payloads; any changed page therefore triggers an authorization-aware
`POST /sync/snapshot` refresh instead of applying stale row data.

- The snapshot requests the exact section allowlist exposed by the API.
- Snapshot pagination follows `snapshotId` and per-section `nextOffsets` until complete.
- Sections and their cursor are committed to SQLite only after every page succeeds.
- A server reset request (expired history or cursor ahead) forces a fresh snapshot.
- Snapshot sessions are explicitly released; server expiry remains the fallback.
- The local cursor advances only after a successful pull or fully materialized snapshot.

The server currently caps one materialized snapshot at 25,000 rows / 24 MiB. If a
user exceeds that cap, the refresh fails closed and the previous cache and cursor remain
intact. Section-by-section UI consumption, device checkpoint registration, and large-account
partitioning remain follow-up work. No local cache entry bypasses server authorization:
the snapshot is rebuilt by the API using current permissions.
