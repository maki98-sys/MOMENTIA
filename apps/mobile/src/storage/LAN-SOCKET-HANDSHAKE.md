# LAN socket handshake integration

This module runs the complete QR-secret mutual-authentication exchange over the
native TCP socket before the encrypted application channel is created.

## Wire protocol

1. Initiator sends a length-prefixed JSON `hello` with protocol version, device
   instance UUID and a fresh 256-bit nonce.
2. Responder validates the initiator identity against the expected QR peer,
   creates its own fresh nonce and replies with `hello`.
3. Both derive a fresh HKDF-SHA256 session key from the one-time QR pairing
   secret and the ordered initiator/responder nonces.
4. Initiator sends its role-bound HMAC-SHA256 proof.
5. Responder verifies it before sending its own role-bound proof.
6. Initiator verifies the responder proof. Only then does either caller receive
   the session key and may create `createLanSecureChannel`.

## Usage

Call `performLanSocketHandshake` on both ends of the connected socket, with
opposite roles, each device's own instance ID, the expected remote instance ID,
and the one-time secret decoded from the user's explicitly approved QR pairing.
Do not call `attachLanSecureChannelToSocket` until this promise resolves.

The handshake is bounded by a default eight-second deadline (configurable up to
30 seconds), caps each message at 4 KiB and the aggregate receive buffer at 8 KiB,
and closes the socket on malformed messages, identity mismatch, bad proofs,
socket errors, or timeout. A new nonce and session key are required for every
connection/reconnect.

The pairing secret must be discarded by the caller immediately after the
handshake. The returned session key must be passed to the secure-channel
constructor and zeroized when that channel closes. This handshake does not
authorize access to events, circles, albums, journals, or other application data.
