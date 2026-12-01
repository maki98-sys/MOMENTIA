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
