# Offline sync lifecycle

The root mobile layout starts the offline sync orchestrator. It attempts synchronization
when the app becomes active, when network connectivity returns, and when the earliest
persisted retry deadline arrives while the app remains foregrounded.

- It requires an authenticated access token before sending queued operations or media.
- It runs the JSON operation queue and binary media pipeline independently so one failure
  does not suppress the other.
- It clears listeners and retry timers when the root layout unmounts.
- Timers are not a background execution guarantee. iOS and Android can suspend the app;
  native background task scheduling and physical-device behavior remain separate work.
- It pulls incremental server changes and reconciles the local entity cache after queued operations and media are processed.
