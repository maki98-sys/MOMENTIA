# LAN TCP transport

This module opens a bounded native TCP listener/client on Android and iOS and
publishes the listener through Bonjour using only the device instance UUID and
protocol version. It does not publish a pairing secret, user identifier,
event identifier, album name, or media metadata.

## Security requirements

- A discovered address is an untrusted network hint, never proof of identity.
- The caller must complete the QR out-of-band pairing flow and mutual HMAC
  verification before calling `attachLanSecureChannelToSocket`.
- The secure channel must be newly derived for each TCP connection.
- Only XChaCha-authenticated envelopes are passed through the stream framing
  codec. Invalid framing or authentication closes the socket.
- Device pairing does not authorize access to a private event, circle, album,
  couple journal, or social object. The application sync layer must still
  enforce the user's server-issued permissions or an explicit local share grant.
- The listener caps concurrent sockets at four. The caller must enforce a
  handshake deadline and close sockets when the app backgrounds or the host stops.

## Current boundaries

This is the native socket + encrypted-frame transport layer. The QR hello/proof
exchange, handshake deadline coordinator, foreground/background lifecycle,
per-object local authorization, media manifest/chunk resume, and physical-device
Android/iOS validation remain separate integration tasks.

## Authenticated session orchestration

Use `establishLanAuthenticatedConnection` instead of attaching the secure channel
manually. It performs the following gates in order:

1. Complete the mutual QR-secret/HMAC handshake on this new TCP socket.
2. Ask the caller's mandatory `authorizePeer(peerInstanceId)` policy whether
   this peer may access the currently selected object/share. The callback must
   check server-authoritative event, circle, or album membership/role (or a
   deliberately issued, scoped local share grant); device pairing alone is not
   sufficient.
3. Derive a fresh directional XChaCha20-Poly1305 channel for this socket.
4. Zeroize the temporary handshake session key and attach the framed encrypted
   transport. No application frame handler or send API is exposed before these
   gates pass.

The caller must clear its QR/pairing state in `onPairingSecretConsumed`, and
must close the returned connection when the share ends, the app backgrounds,
authorization is revoked, or the host stops. A failed authorization closes the
socket. Do not reuse a pairing secret or session key on reconnect.
