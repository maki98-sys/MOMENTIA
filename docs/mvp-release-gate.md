# MOMENTIA — MVP release gate

**Baseline:** `main` at `f3fd927219be2320f258db23e4bff4bc11cb97b4` (2026-12-13; after PR #372).  
**Purpose:** define a small, testable release that can be installed and used for a real event without claiming that every planned Momentia experience is production-ready.

## V1 product promise

A signed-in member can use three primary services: **Eventos**, **Social Audio**, and **Álbum Digital**. Eventos supports social events, private couple experiences and invitation-only circles. Members can invite people, contribute photos to authorized collaborative albums, and revisit all accessible photos and event origins from their personal Digital Album. Social Audio provides shared sessions using audio files already stored on each participant's phone. The app verifies a local file fingerprint; it does not use YouTube or Spotify. Every participant must have the same audio file locally, and the server coordinates authorized session state, queue and playback position. Online/offline continuity is a transversal capability across the three services, including authorized cache and recoverable queued work.

V1 is not the complete Momentia vision. The public social network, follower/feed growth features, expanded guest web participation, creator discovery, monetization and public store launch remain outside this product scope. The native local-file player and cross-device synchronization must pass integration and device acceptance; no external music-provider SDK/account is part of this V1 design.

## Release-critical journeys

| ID | Journey | Current repository evidence | MVP acceptance gate |
|---|---|---|---|
| MVP-01 | Install and open mobile app | Expo app, route guard, tab navigation, camera/gallery dependencies | Build installs and launches on one supported Android and one iOS device; no startup crash |
| MVP-02 | Register, verify email, sign in, sign out | Firebase client and MOMENTIA session exchange code; provider configuration is external | Real Firebase project configured; verification, login, refresh, logout and revoked-session paths pass on devices |
| MVP-03 | Create private event | Event creation screen and spaces API exist | Create event from app; reload and confirm membership/owner role from API |
| MVP-04 | Invite and join | Event invitation inbox, QR/deep-link route and API invitation flows exist | Second account joins using link/QR; expired, reused and unauthorized tokens are rejected |
| MVP-05 | Capture/select and upload photos | Capture/composer, multi-selection, multipart upload and worker processing exist | Real photo reaches ready state; upload retry works; rejected/quarantined asset is not shown as published |
| MVP-06 | Collaborative album | Space album screen, album API and media lifecycle E2E exist | Owner and invited member see authorized album items; removed member loses access |
| MVP-07 | Guest web participation | PWA invitation, authorized album and multipart upload implementation/tests exist | Supported mobile browsers complete invite and upload; no access outside invite scope |
| MVP-08 | Offline continuity | SQLite cache, persistent operation/media queues, retry orchestrator and sync pull exist | Airplane-mode read works from authorized cache; queued changes recover after app restart; conflicts and revoked access are handled safely |
| MVP-09 | Privacy and account safety | API authorization/E2E coverage, media access checks, session lifecycle and privacy endpoints exist | Security regression suite passes; no cross-member media or event access; deletion/export policy reviewed |
| MVP-10 | Operational deployment | Docker, worker and CI workflows exist | Staging API, PostgreSQL, object storage and worker deployed with secrets/alerts/backups; restore drill succeeds |
| MVP-11 | Personal Digital Album | Album API and membership-scoped event albums exist; V1 aggregate endpoint and mobile view are being implemented | User sees sent/received photos, event metadata, event history and original album links without cross-space leakage |
| MVP-12 | Social Audio synchronized playback | Local device-library picker, SHA-256 track fingerprint, native player, queue, host controls, Socket.IO presence and authoritative playback clock exist | Two authorized devices each select the same local audio file and demonstrate aligned position, pause/resume, seek and track changes |
| MVP-13 | Couple and circle experiences | Space types, membership and invitation primitives exist; mobile creation/acceptance flows are being integrated | Couple experience requires two-person consent and private access; circles remain invite/approval controlled |

## Included in the first MVP

- Account and profile basics.
- Private events, memberships, invitations and RSVP.
- Photo capture/selection, resumable upload, processing and collaborative albums.
- Read-only offline cache plus persistent retry/synchronization for supported operations.
- Three primary V1 services: Eventos, Social Audio and Álbum Digital.
- Couple invitation creation and inbox acceptance/rejection are connected to the authenticated API contract; private-circle experiences remain inside Eventos.
- Privacy, reporting and operational minimums required for a controlled beta.

## Explicitly deferred from MVP

- General-purpose public social network, public feed, followers, recommendation/discovery and creator growth features.
- Expanded guest web participation as a V2 experience; existing PWA code should be preserved and can be reused.
- Public social network and expanded guest web participation (V2). The couple journal's device-bound encrypted key envelopes and mutual safety-number verification are in V1 scope.
- Production LAN transfer beyond the explicitly validated local/offline capability. Authenticated transport and durable chunk storage still require full integration and device validation.
- Billing, subscriptions, storage upgrades and payment provider activation.
- App Store / Play Store public release, marketing site and production-scale capacity claims.

## Parallel workstreams

1. **Mobile UX and app integration:** consolidate auth, event creation, invite acceptance, capture, album viewing and account/profile states into one tested path.
2. **API and data:** close contract gaps across event/member/media/album endpoints; preserve immutable applied migrations; add end-to-end regression coverage for the exact mobile journey.
3. **Media pipeline:** verify upload → quarantine → worker processing → ready → album visibility and deletion/revocation.
4. **Offline/sync:** prove restart recovery, idempotency, cursor reset, conflict policy and permission revocation; do not promise background sync when the OS may suspend the app.
5. **Guest web:** verify browser compatibility, invitation expiry, upload recovery and strict scope isolation.
6. **Security/operations:** production env validation, rate limits, DAST/security review, monitoring, backups and restore.
7. **Release engineering:** reproducible Android/iOS builds, staging deployment, smoke tests, beta acceptance and rollback.

## Evidence rules

- A source file or mock test alone is not acceptance evidence.
- Unit tests prove local behavior; API E2E proves server behavior; neither proves Android/iOS device behavior.
- MemoryDatabase tests do not count as SQLite integration tests.
- A green CI run must be attached to the exact commit being assessed.
- Provider configuration, staging deployment, device tests and store publication remain blocked until the owner completes the required external setup.
- Never raise the project percentage because a checklist was written. Recalculate only from accepted gates and evidence.

## Definition of MVP-ready

The MVP is ready for a controlled beta only when MVP-01 through MVP-10 have explicit evidence, no open critical/high security issue remains, all release-critical CI workflows are green on the release candidate, the event journey passes with two real accounts, and at least one Android plus one iOS device have completed the journey. Deferred features must be clearly labeled unavailable in the app and in release notes.

## Current baseline notes

- Latest verified main commit at this baseline: `f3fd927219be2320f258db23e4bff4bc11cb97b4` (PR #372).
- December 12 integration evidence through PR #347 is recorded in `docs/audits/addendum-2026-12-12-pr343-347.md`; the earlier addenda preserve the history and this addendum supplements, but does not replace, the release acceptance gates above.
- The repository contains Expo mobile, NestJS API, PostgreSQL migrations, a guest PWA and a media worker.
- Social Audio V1 is device-library-only: no YouTube/Spotify provider playback. Each participant must have the same local track; file matching uses size and SHA-256 fingerprint.
- The couple journal implements X25519/HKDF-SHA256/AES-256-GCM key envelopes, device registration/revocation and mutual safety-number verification; full acceptance still requires security review and device lifecycle validation.
- The mobile app already has routes/components for feed, events, circles, couples, audio, capture, profile and albums; their presence does not establish complete user journeys.
- LAN resumable session storage/control contracts exist, but the active TCP endpoint does not yet negotiate resume-state and retransmit missing chunks end-to-end.
- Firebase, production API/database/storage, Redis multi-instance, push credentials, physical-device validation and store signing are external release dependencies.


## Evidence update — 2026-12-12 (PR #337–#341)

- Guest PWA now releases private album blob URLs and removes rendered image nodes on session exit/page exit (#337; Guest Web Check passed).
- Mobile media drafts eligible for retry are selected again after process restart; a Node 22 SQLite file test closes/reopens the database and checks retained upload identifiers (#338; Mobile Check passed). This is not Expo native SQLite or OS background execution evidence.
- Mobile validates remote received-part manifests before skipping local chunks (#339; Mobile Check passed).
- PostgreSQL E2E proves a persisted upload part is returned in the owner-scoped received_parts manifest with part number, byte size and SHA-256 checksum (#340; API Check, coverage, PostgreSQL E2E, production container and media worker/FFmpeg integration passed).
- Offline sync now listens for session changes after token set/refresh/clear and does not schedule retry polling while signed out (#341; Mobile Check passed before merge and post-merge run 49003228473 completed with success).

These changes strengthen upload recovery and auth-triggered sync, but do not satisfy MVP-08 by themselves. Native Expo SQLite behavior, Android/iOS lifecycle tests, conflict/revocation acceptance, and two-device LAN transfer remain open. Background execution is not promised when the OS suspends the app.


## Evidence update — 2026-12-12 (PR #343–#347)

- Upload create/recovery responses now use consistent identifiers, and the regression test protects the idempotent resume contract (#343).
- Guest PWA reuses uploads in progress, validates remote part manifests, and verifies the selected file's size and SHA-256 before recovering an upload (#344–#345).
- Mobile upload state distinguishes byte transfer from moderation/processing completion. Only `ready` assets become locally `SYNCED`; rejected or failed assets become terminal and are excluded from retry queues (#346–#347).
- The guest PWA and owner-scoped API expose and handle moderation rejection even when the asset remains quarantined (#347).
- PR #347 pre-merge Mobile Check, API Check, API coverage and Guest Web Check all passed; the post-merge workflows are tracked separately on main.

These changes close important client/server contract gaps, but do not complete MVP-03/MVP-04 acceptance by themselves. Native Expo SQLite behavior, physical Android/iOS acceptance, two-account event journey, and browser/device compatibility remain open.


## Evidence update — PR #349

- PostgreSQL E2E now verifies the rejected moderation path end to end at the service/database layer: quarantined asset, rejected moderation verdict, no variants/finalization, owner-visible upload metadata, and denied media content access.
- Post-merge API Check `49031596583` and API coverage `49031596570` passed on merge commit `dd0b701225a83657d1393d4a5a03792830aaea56`.
- This simulates the scanner verdict and validates server behavior; it is not a live antivirus-engine test or physical-device acceptance.

The controlled-beta gates still require the full two-account event journey, native Expo SQLite/device acceptance, staging deployment and operational readiness.


## Evidence update — 2026-12-13 (PR #364–#372)

- Guest-contribution API E2E coverage now exercises a real guest invite, token redemption, member-visible album contribution, timeline visibility, and denial of other users' media/admin-only album access (#364, #366).
- Mobile capture immediately starts the durable media sync pipeline when online, while retaining the local draft for offline/retry behavior (#365; Mobile Check passed).
- Capture launched from an album now persists the destination event and album IDs with the local media draft (#367; Mobile Check passed).
- Media drafts now retry album attachment after asynchronous server processing reaches `ready`. The local SQLite row retains the target IDs and attachment state, while the API contribution endpoint returns the existing album item after an idempotent retry instead of duplicating it (#368; API Check, API Coverage and Mobile Check passed before merge; post-merge API Check, API Coverage and Mobile Check passed).
- Returning from Capture refreshes the album items and album list so the newly attached photo appears without requiring a manual app restart (#369; Mobile Check passed).
- Mobile invitation redemption remains successful if the follow-up pull/refresh fails; the UI no longer misreports an already-committed server acceptance as a failed invitation (#370; Mobile Check passed).
- Online event creation now creates the initial member-visible `Momentos del evento` album in the same transaction (#371; API Check and API Coverage passed).
- Offline-created events now receive the same default album when the queued event is replayed by sync, also in the same transaction (#372; API Check and API Coverage passed before merge; post-merge API Check `49118771387` and API Coverage `49118771327` completed successfully).

These changes strengthen the event → invitation → capture → upload → processing → album path and close the online/offline default-album inconsistency. They do not establish the complete two-device acceptance journey or native background execution. Durable album-attachment recovery after process restart is now covered by a real SQLite close/reopen regression test in PR #373. The Mobile Check passed on the exact PR head commit (`5b2cd486`), and PR #373 was merged as `f12abee40e9137d31e3d6c184983a2d5fa48fc84` on 2026-12-13. This validates persistence/query eligibility after restart; it does not simulate native OS background execution or a physical-device lifecycle.

The release gates remain unchanged: source and CI evidence do not substitute for Firebase/provider configuration, staging deployment, two-account acceptance, and Android/iOS device validation. Physical-device tests and APK installation are tracked separately from code-completion progress.


## Evidence update — PR #373 (2026-12-13)

- The pending album-attachment query is now shared by the mobile sync implementation and its SQLite regression test.
- A real SQLite database is closed and reopened between writing a SYNCED/PENDING draft and querying due work. The test verifies the event/album target IDs and remote asset ID survive, future-backoff rows are excluded until due, and drafts without an album target are not selected.
- Mobile Check passed on PR head `5b2cd486b5381f707f051fe2b97b077c444b253e` (push run `49118875260`); PR #373 merged as `f12abee40e9137d31e3d6c184983a2d5fa48fc84`.
- This is persistence and query-layer evidence, not proof of native OS background execution or Android/iOS physical-device acceptance.



## Evidence update — PR #376 (2026-12-13)

- PostgreSQL E2E now exercises one continuous server-side journey: create an event through `SpacesService.create`, verify its automatically-created member-visible `Momentos del evento` album, create and redeem a guest invitation, add guest-owned ready media, and verify the item appears in both the album and event timeline.
- API Check passed on PR head `296ff00a138535f0d212dabcfbd53cfca4888a20` (run `49120556320`; 19/19 steps) and API Coverage passed on the same head (run `49120556317`; 9/9 steps).
- PR #376 merged into `main` as `28455ed4d5208401951e77218bb42cde6f39105b`.
- The explicit return type on `SpacesService.create` aligns the service contract with the created space identifier; it does not change runtime behavior.
- This is PostgreSQL service/API journey evidence. It does not replace the real two-account acceptance flow on Android/iOS, nor validate physical camera/gallery behavior or provider configuration.


## Evidence update — 2026-12-13 (PR #381, follow-up)

- Mobile couple-space creation now sends the required space name and invitee account to the authenticated `/spaces/couple-invitations` endpoint.
- Eventos now exposes the pending couple-invitation inbox; accept/reject actions use the invitation ID and decision contract implemented by the API, and accepted membership triggers an authorized snapshot refresh.
- This closes a previously mismatched mobile/API contract in the couple invitation path. It does not yet prove the full two-account journey on devices; invitee account discovery, notification delivery and device acceptance remain release checks.
- The new mobile changes are awaiting their own exact-SHA CI run. Do not count this as an accepted MVP-13 gate until CI and end-to-end evidence are complete.
