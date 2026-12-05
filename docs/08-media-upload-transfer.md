# Media upload and byte-transfer contract

## API contract

All routes require a MOMENTIA bearer session.

### 1. Create upload

`POST /api/v1/media/uploads`

Send JSON metadata and a stable, unique `Idempotency-Key` for the logical upload. Metadata includes file name, MIME type, declared size, SHA-256 checksum, optional capture timestamp/timezone and GPS consent.

The current API accepts media files up to **200 MiB**. The server validates ownership, idempotency, declared metadata, quota and upload state. The returned upload identifier is the stable handle for all subsequent requests.

### 2. Transfer bytes

Two transfer modes are available:

- **Single request:** `PUT /api/v1/media/uploads/:uploadId/content`, with `Content-Type: application/octet-stream` and the exact file bytes.
- **Resumable multipart:** `PUT /api/v1/media/uploads/:uploadId/parts/:partNumber`, with `Content-Type: application/octet-stream`, a zero-based part number and `X-Part-SHA256`. Each part is limited to **8 MiB**.

The mobile client currently sends **4 MiB** parts to keep transient memory lower. The PWA sends parts up to 8 MiB. Both use the same server contract.

The client must use the same upload ID and checksum for retries. It must query the upload/parts state before retransmitting parts after an interruption. A part is not considered complete merely because the client started a request.

### 3. Complete resumable upload

`POST /api/v1/media/uploads/:uploadId/complete`

The server validates the received part set, assembles the file, verifies size and SHA-256, and advances the upload/asset state. Clients should query `GET /api/v1/media/uploads/:uploadId` to reconcile after timeouts or process restarts. The upload-detail response includes the declared file checksum and the server-confirmed received parts.

Additional operations:
- `GET /api/v1/media/uploads?limit=...` lists the authenticated user's uploads.
- `DELETE /api/v1/media/uploads/:uploadId` cancels an upload.
- `GET /api/v1/media/assets/:assetId` reads asset status.
- Authorized content/variant routes serve only assets the user is allowed to access.

## State semantics

The following are different states and must not be conflated:

1. **Created / uploading:** metadata or parts have been accepted, but the file is not yet complete.
2. **Uploaded / quarantined:** bytes are durably received and integrity-checked, but are not trusted or publishable.
3. **Processing:** scanner/transcoder/derivative pipeline is running.
4. **Ready:** server processing has approved the asset for authorized use.
5. **Published/attached:** a product entity (post, album item or timeline entry) references the ready asset.

The mobile compose flow must only offer assets whose server status is `ready`.

## Storage and operations

- Storage keys remain opaque in PostgreSQL; physical paths never leave the storage adapter.
- Local filesystem storage is intended for development/single-instance environments and must be on a persistent volume.
- Production must use an approved durable object-storage provider, private buckets, least-privilege access, encryption and lifecycle rules.
- Worker staging paths and uploaded content must be size-limited, checksum-verified and cleaned after success/failure.
- A reconciliation process is required for orphaned staging files or objects after a crash between object write and database commit.
- Reverse-proxy request limits, streaming-to-disk and concurrency limits must match the API's configured limits.

## Client implementation status at the 2026-12-05 audit and subsequent remediation

- **Guest PWA:** multipart upload in 8 MiB chunks, SHA-256 incremental hashing, retry and partial-resume logic. Resume is initiated when the guest reselects the same file; the browser does not automatically restore a file handle after a full browser restart.
- **Mobile app:** PR #283 is integrated in `main`. It uses 4 MiB chunks, incremental whole-file SHA-256, per-part SHA-256, a persisted upload ID, server-side part reconciliation and final assembly. It no longer reads the complete file into Base64 memory or uses the single-request endpoint for this flow.
- **Mobile tests:** CI validates typechecking and pure part-planning/reconciliation tests. Real Android/iOS interruption, process-restart and memory profiling remain pending.

## Security and privacy

- Never expose storage paths or public object URLs.
- GPS is opt-in; the mobile client sends `gpsConsent: false`.
- MIME declarations must be checked against file signatures and successful decoding in the processing pipeline.
- A quarantined upload must not be exposed in feeds/albums as ready media.
- Logout, account deletion, membership revocation and media deletion must be reflected in authorization and cache invalidation.
