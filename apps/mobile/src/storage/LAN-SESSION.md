# Authenticated LAN session orchestration

Use `startLanAuthenticatedHost` on the device displaying the pairing QR and
`connectLanAuthenticatedPeer` on the device scanning it. Both sides must pass
the same exact EVENT, CIRCLE, or ALBUM scope and an explicit authorization
callback. The callback must verify that the paired device is allowed to receive
that resource; pairing by itself never grants membership.

## One-use pairing

The host consumes its in-memory pairing secret on the first accepted TCP
socket. A failed or unrelated connection therefore invalidates that QR attempt;
stop the host and generate a fresh secret/QR before retrying. The client consumes
its local reference when starting the authenticated connection. Do not persist,
log, or put the secret in Bonjour TXT records. JavaScript strings cannot be
reliably zeroized; the decoded mutable 32-byte key is zeroized after HKDF
derivation, and the short-lived string reference is dropped as soon as practical.

## Lifecycle

Call `stop()` when the sharing screen closes or the app leaves the supported
foreground sharing flow. A new TCP connection requires a new QR secret and a
fresh handshake/session key. The host currently accepts one pairing attempt per
start; callers must surface `onError` and only expose a connection after the
authenticated connection promise resolves.

## Authorization

The callback is mandatory. Online callers should revalidate server permissions.
Offline callers must apply an explicit, bounded local sharing policy and deny
when its freshness or membership cannot be established. This orchestration
module does not create membership, issue grants, or synchronize SQLite records;
it only connects the existing authenticated transport to native TCP/Bonjour.
Physical Android/iOS validation and the application-level event/album transfer
protocol remain outstanding.
