# Mobile offline operation queue

The mobile queue persists domain mutations in SQLite and sends only the operation types
supported by the authenticated `POST /sync/push` contract. It never accepts arbitrary
URLs or HTTP methods from queued payloads.

- Enqueue with `enqueueSyncOperation`; retain the returned UUID as the idempotency key.
- Operations can declare dependencies. A dependent operation is not sent until every
  prerequisite is in `SYNCED`; failed prerequisites permanently block dependents.
- The worker batches at most 50 operations, matching the API envelope limit.
- Network failures and transient HTTP statuses retry with exponential backoff and jitter.
  Server-side rejected operations are permanent until the user explicitly retries them.
- A process interrupted while an operation is `UPLOADING` replays the same operation ID.
  The server's receipt table makes this replay idempotent.
- `payload_version` is persisted locally for future migrations; the current server
  contract accepts the existing payload shapes and does not consume this field.
- Media upload remains a separate pipeline because it transfers binary content and
  must not be represented as a JSON sync mutation.

Device-level background scheduling, connectivity transitions, and restart recovery
still require Android/iOS validation in the final physical-device pass.
