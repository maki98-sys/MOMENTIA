# LAN service discovery

Momentia uses Bonjour/mDNS service discovery to find nearby phones on the same
local network. The mobile client scans for `_momentia-sync._tcp` on `local.`.

## Native setup

- `react-native-zeroconf` is a native dependency. Use a development or production
  build generated after installing the package; Expo Go does not contain this module.
- iOS declares `NSLocalNetworkUsageDescription` and
  `NSBonjourServices: ["_momentia-sync._tcp"]` in `app.json`.
- Android declares network and Wi-Fi multicast permissions in `app.json`.

## Discovery contract

A Momentia peer must advertise TXT values:

- `instanceId`: UUID generated for the current app instance.
- `protocolVersion`: `1`.

The service must publish a TCP port. The discovery client accepts only private or
link-local IPv4 addresses and valid ports. Invalid or unrelated services are ignored.

`startLanDiscovery` checks local-network access, starts scanning, reports resolved
peers and removals, and returns a session with an explicit `stop()` cleanup method.
Discovery results are untrusted hints, not proof of identity. Never send private
content to a discovered address until a separate authenticated handshake succeeds.

## Current boundary

This block adds native service discovery only. It does not yet publish a service,
host an HTTP/TCP endpoint, authenticate peers, transfer media, or replicate SQLite
mutations. Those are separate LAN transport and security tasks. Android/iOS
permissions and real-device multicast behavior must be validated in development
builds on a shared Wi-Fi network; some guest Wi-Fi networks isolate clients.
