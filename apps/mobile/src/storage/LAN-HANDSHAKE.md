# LAN mutual-authentication handshake

This module adds the cryptographic core for explicit QR-based peer pairing. It is
not yet a network transport and must not be treated as proof that a socket peer
has been authenticated until both sides exchange and verify the proofs.

## Pairing flow

1. The user on the receiving device explicitly starts pairing and displays a QR
   containing a fresh 256-bit Base64URL pairing secret and the receiver's instance ID.
2. The initiating device scans the QR and asks the user to confirm the peer identity.
3. Both devices create fresh 256-bit nonces in `LanHandshakeHello` messages.
4. Both derive the same 256-bit session key using HKDF-SHA256 over the one-time
   pairing secret and the ordered initiator/responder nonces.
5. Each side sends a role-bound HMAC-SHA256 proof over both device IDs and nonces.
   The initiator proof and responder proof are distinct; both must verify.
6. The pairing secret is discarded after the handshake. The session key is
   zeroized when the session closes.

The caller must generate new nonces for every attempt and reject mismatched
protocol versions, instance IDs, incomplete proofs, and timed-out handshakes.
Never log the QR secret, HMAC proofs, or session key.

## Security boundary

- A discovered Bonjour service is still untrusted until the mutual proof succeeds.
- HMAC authenticates the handshake but does not encrypt application payloads.
- Do not transfer photos, journal entries, tokens, or other private data over
  plaintext HTTP/TCP. The transport must add authenticated encryption (AEAD),
  peer binding, bounded frame sizes, transfer authorization, and replay protection.
- A QR pairing secret must be shared only after explicit user consent. It is
  one-time and must not be stored in SQLite, AsyncStorage, logs, or analytics.
- This module is a cryptographic building block. No listener, publisher, socket,
  pairing UI, or file transfer is implemented by this change.
