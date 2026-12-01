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

## Offline space, event, and circle operations

The SQLite operation queue and API support these event/circle workflows:

| Operation | Offline queue type | Authorization enforced on replay |
|---|---|---|
| Create an EVENT or CIRCLE space | `space.create` | Active owner account; plan feature flags and owner quota; owner membership and type-specific details created transactionally |
| Create a circle join request | `circle.join_request.create` | Active user; active visible circle with approval policy; no active membership, ban, or blocking conflict; request does not grant membership |
| Cancel own pending circle join request | `circle.join_request.cancel` | Request must belong to the syncing user, target the same active circle, and still be pending |
| Approve or reject a circle join request | `circle.join_request.respond` | Active circle owner/admin/moderator; pending request; approval rechecks requester status, blocks, bans, and membership |
| Create direct event invitation | `event.invitation.create` | Active event owner/admin; active recipient; no block, active membership, ban, or duplicate unexpired pending invitation |
| Accept or reject direct event invitation | `event.invitation.respond` | Invited account only; pending and unexpired invitation; event, inviter, account, membership, and block state revalidated |
| Cancel direct event invitation | `event.invitation.cancel` | Active event owner/admin; invitation must still be pending |
| Set or remove event RSVP | `event.rsvp.set`, `event.rsvp.remove` | Existing event membership and the same authorization rules as the online RSVP service |

The server applies every queued operation through the normal sync transaction and
operation receipt. The same operation UUID is used for retries; replays cannot create
duplicate effects. Membership is granted only after the server accepts an invitation
or an authorized circle approval. Rejection and cancellation do not grant access.

Media binary uploads remain a separate queue from JSON sync operations. Couple-space
creation remains a separate consent flow and is not covered by `space.create`.

## Boundaries and remaining validation

- The queue is replayed when connectivity returns; offline acceptance is not treated as
  server confirmation until the operation result is received.
- The app does not grant access based only on locally queued invitations or join requests.
- Online-only invitation-link creation/revocation and their deep-link flows are not
  represented by the operation types listed above.
- Physical Android/iOS airplane-mode, reconnect, duplicate replay, and multi-user
  event/circle tests remain part of device validation.
