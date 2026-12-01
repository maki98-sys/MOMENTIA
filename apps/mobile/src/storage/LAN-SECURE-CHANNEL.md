# LAN encrypted data channel

This module is the authenticated-encryption layer used after the QR pairing
handshake has succeeded. It is transport-independent: it encrypts and validates
binary frames but does not open sockets or publish Bonjour services.

## Cryptographic construction

- Cipher: XChaCha20-Poly1305 (256-bit key, 192-bit nonce).
- Key separation: HKDF-SHA256 derives independent initiator-to-responder and
  responder-to-initiator keys and nonce prefixes from the fresh handshake session key.
- Nonce: 128-bit directional prefix plus a 64-bit big-endian sequence number.
- Authentication: sender, recipient, protocol version, sequence, and frame type
  are encoded inside the authenticated ciphertext.
- Replay/order: each direction starts at sequence zero and accepts only the exact
  next sequence. Duplicate, skipped, or reordered frames are rejected.
- Bounds: payloads are limited to 256 KiB per frame; ciphertext and header lengths
  are checked before use.
- Lifecycle: keys are held in memory only and zeroized when `close()` is called.

The caller must create a new pairing handshake and session key for every new
transport connection. Never persist a channel sequence or reuse the same session
key after reconnect. The TCP transport must preserve frame boundaries with a
length-prefixed envelope, apply connection/read timeouts, and close the channel
when the socket or app lifecycle ends.

## Frame protocol

Each encrypted envelope contains protocol version, sender ID, recipient ID,
sequence number, and Base64URL ciphertext. The plaintext begins with an encrypted
header repeating the sender, recipient, sequence, frame marker, and frame type;
this prevents envelope metadata substitution. Supported types are `control`,
`sync`, and `media`.

The module intentionally does not trust LAN discovery data. The transport caller
must bind the authenticated peer ID to the discovered instance, obtain explicit
user authorization for each transfer, and enforce per-event/circle access rules
before exposing private content.

## Remaining work

- TCP listener/client integration and service publishing.
- Length-prefixed stream framing, partial-read buffering, timeouts, and backpressure.
- Transfer manifests, chunk checksums, resumable uploads, quotas, and cleanup.
- App foreground/background and network-change lifecycle.
- Physical Android/iOS LAN tests on a shared Wi-Fi network.

## Automated coverage

`lan-secure-channel.test.ts` verifies bidirectional binary encryption, tamper
rejection, replay/order protection, peer binding, payload bounds, and channel
closure. The mobile CI workflow runs this test suite.
