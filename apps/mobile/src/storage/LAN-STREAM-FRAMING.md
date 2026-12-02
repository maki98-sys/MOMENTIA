# LAN TCP stream framing

The LAN transport uses a four-byte unsigned big-endian length prefix followed by
one UTF-8 JSON serialization of a `LanSecureEnvelope`. The envelope's ciphertext
is produced by `createLanSecureChannel`; this framing layer never accepts raw
application payloads as a substitute for the encrypted envelope.

## Limits and failure behavior

- Maximum serialized envelope: 384 KiB.
- The decoder handles fragmented headers, fragmented payloads, and multiple
  frames coalesced into one TCP data event.
- Invalid lengths, invalid UTF-8/JSON, and malformed envelope shapes poison the
  decoder and clear its buffered bytes. The socket owner must close the peer
  connection; stream resynchronization is intentionally not attempted.
- Call `close()` when the socket closes, errors, or the app abandons the session.

## Security boundary

This is a framing codec, not a socket implementation. It does not authenticate
the peer, authorize a sync/media transfer, open a listener, publish Bonjour,
or encrypt data itself. The caller must complete the QR mutual-authentication
handshake, construct a fresh secure channel for each socket connection, and
pass only its encrypted envelopes through this codec. Pairing alone does not
grant access to private events, circles, albums, or journals.
