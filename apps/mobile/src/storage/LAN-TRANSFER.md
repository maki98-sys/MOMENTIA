# Scoped LAN bundle transfer

This protocol runs only over a `LanTcpSecureConnection` returned after mutual
QR/HMAC authentication and exact EVENT/CIRCLE/ALBUM scope authorization.

- JSON bundles are capped at 8 MiB and split into 192 KiB chunks.
- A manifest binds the transfer UUID, exact resource scope, total byte length,
  chunk count and SHA-256 digest.
- The receiver accepts only the configured exact scope, rejects duplicate,
  missing, malformed or out-of-range chunks, and calls `onComplete` only after
  reassembling the full bundle and verifying SHA-256.
- Temporary chunk buffers are cleared when the receiver closes or a transfer
  completes/fails.

The module deliberately does not decide which event, circle or album records
may be exported, does not merge records into SQLite, and does not grant
membership. The caller must revalidate permissions and provide a schema-aware,
idempotent importer. Do not pass couple-journal plaintext or unrelated social
data into this transport. A successful local `send` means bytes were handed to
the socket API, not that the remote device committed them. Delivery receipts,
resumable transfer and conflict resolution are separate work.
