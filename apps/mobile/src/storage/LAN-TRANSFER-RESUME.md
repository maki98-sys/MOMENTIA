# LAN resumable transfer storage

## Scope of this increment

This increment adds the durable SQLite primitives needed to resume an interrupted LAN bundle transfer. It does **not** yet change the active wire protocol or claim that a transfer resumes automatically after reconnecting.

## Persistence model

- `lan_transfer_sessions` stores the transfer identity, authorized resource scope, expected byte length, chunk count, whole-bundle SHA-256, received count and lifecycle state.
- `lan_transfer_chunks` stores each independently verified chunk under the transfer ID and chunk index.
- Both tables are local to the device and use a foreign key with cascade deletion.
- A repeated chunk is accepted only when its length, SHA-256 and encoded bytes exactly match the existing row.
- Reusing a transfer ID with a different scope, size, chunk count or whole-bundle hash is rejected.
- `getLanResumableTransferState` returns the received and missing indexes after a process restart.
- `readLanResumableChunks` returns only explicitly requested chunks and requires the exact resource scope.

## Limits

- Maximum bundle: 8 MiB.
- Chunk size: 180 KiB.
- Maximum chunk count: 47 (schema safety ceiling; the current 8 MiB / 180 KiB framing uses at most 46).
- Only EVENT, CIRCLE and ALBUM scopes are accepted.
- Chunks are stored as Base64URL text, so SQLite disk usage is larger than the raw payload.

## Remaining integration work

1. Wire manifest handling to `beginLanResumableTransfer`.
2. Persist each incoming chunk with `persistLanResumableChunk` instead of keeping the only copy in the in-memory receiver.
3. Add authenticated control messages to negotiate missing chunk indexes after reconnect.
4. Make the sender retransmit only missing indexes using the original transfer ID and verify the complete bundle hash before staging.
5. Atomically move a completed session to STAGED and clean up chunk rows only after the durable inbox has committed.
6. Add real SQLite restart tests and two-device Android/iOS tests, including Wi-Fi loss and app process termination.

## Current status

Storage foundation and deterministic unit coverage are in this branch. Active receiver/sender integration and physical device validation remain pending.
