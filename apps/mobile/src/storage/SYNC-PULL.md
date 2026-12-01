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

When a push-enabled device has a registered device ID, the client also posts the
committed cursor to `POST /sync/checkpoint`. This is a best-effort retention hint: a
checkpoint failure never invalidates the local cache or blocks synchronization. Devices
without push registration continue syncing without a checkpoint.

The server currently caps one materialized snapshot at 25,000 rows / 24 MiB. If a
user exceeds that cap, the refresh fails closed and the previous cache and cursor remain
intact. Section-by-section UI consumption and large-account partitioning remain follow-up work. No local cache entry bypasses server authorization:
the snapshot is rebuilt by the API using current permissions.


## Offline space and membership operations

The SQLite operation queue can create an owner's EVENT or CIRCLE space with
`space.create`. It can also create and cancel the signed-in user's own circle join
request with `circle.join_request.create` and `circle.join_request.cancel`.

Join-request creation is accepted only for an active, visible circle whose join policy
is `approval`. The server checks account status, existing membership, bans, and block
relationships when the queued operation is replayed. A request does not grant access;
an authorized circle owner, admin, or moderator can approve or reject it online or through an offline sync operation when connectivity returns. Replays use the
same operation UUID and server receipt, so a retry does not create a second request.

Cross-user invitations, invitation responses, and moderator review are not currently
implemented as offline queue operations.


## Offline direct event invitations

The mobile queue supports `event.invitation.create`, `event.invitation.respond`,
and `event.invitation.cancel`. Creation requires an active event owner or admin;
response is restricted to the invited account and revalidates the event, inviter,
account, expiry, membership, and block state at replay time. Acceptance creates or
restores only the invitee's member membership inside the same transaction. Rejection
never grants membership. Cancellation requires an active event owner or admin.

All three operations use the normal sync receipt and idempotency key. The API writes
the same audit events as the online invitation service. Offline replay does not bypass
server authorization or make event membership available before the server accepts it.


The circle review operation `circle.join_request.respond` accepts `spaceId`,
`requestId`, and a `decision` of `approve` or `reject`. Only an active circle
owner, admin, or moderator can review a pending request. Approval rechecks requester
account status, blocks, bans, and membership before granting membership; rejection
never creates membership. Both outcomes record the reviewer and an audit event.
