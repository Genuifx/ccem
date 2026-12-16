# CCEM Relay Protocol v1

Self-hosted relay that lets a single owner's phones / browsers operate the
sessions on their desktops. Design rationale: `docs/plans/2026-12-13-self-hosted-relay-mobile-access.md`.

Reference implementation: `packages/relay-protocol` (plain ESM, used by the
relay in `server/relay/` and by the H5 client) and
`apps/desktop/src-tauri/src/relay_host/` (Rust, desktop host). Both sides are
checked against `packages/relay-protocol/test-vectors/e2ee-v1.json`.

## Roles and trust

| Party | Holds | Can |
|---|---|---|
| Relay (`ccem-server`) | owner token, sha256(deviceSecret) per device, host public keys | admit / route sockets, see metadata (who connected when, sizes) |
| Desktop host | `HS` (X25519 static), paired device static public keys, pairing codes | decide everything; the only source of truth |
| Device (H5) | `DS` (X25519 static, IndexedDB), deviceId + deviceSecret, pinned `HS.pub` | talk to the host over E2EE |

The relay can neither read session content nor inject commands: every
device ↔ host message after the handshake is XChaCha20-Poly1305 sealed with
keys that require `HS` (pinned in the QR code) and `DS` (registered at pairing).

Encoding: all binary values are base64url without padding. All frames are JSON
text WebSocket messages with a string field `t`.

## Host socket — `wss://<relay>/v1/host`

Upgrade headers:

- `Authorization: Bearer <ownerToken>`
- `X-CCEM-Host-Key: <HS.pub>` — the relay derives `hostId = b64url(sha256(HS.pub)[0..16])`; hosts never self-report an id.
- `X-CCEM-Host-Label: <url-encoded label>`
- `X-CCEM-Relay-Protocol: 1`

Handshake:

1. relay → `{"t":"challenge","relayEph":<pub>,"nonce":<32 bytes>}`
2. host → `{"t":"proof","proof": b64url(HMAC-SHA256(X25519(HS, relayEph), "ccem-relay-host-proof/v1" ‖ nonce ‖ relayOrigin))}`
   `relayOrigin` is the origin the host was configured with (e.g. `https://relay.example.com`).
3. relay → `{"t":"hello-ack","hostId":...}`. A previous socket for the same hostId is closed with 4409.

Relay → host: `open{connId,deviceId,kind:"invite"|"resume"}`, `data{connId,d}`,
`closed{connId,code}`, `invite-created{reqId,token,expiresAt}`,
`result{reqId,ok,code?}`, `ping`, `pong`.

The relay sends `hello-ack` before any `open` for devices that were already
waiting, because hosts ignore everything but the handshake until then.

Host → relay: `data{connId,d}`, `close{connId,code}`, `invite-create{reqId}`,
`pair-commit{reqId,connId,deviceId}`, `device-revoke{reqId,deviceId}`,
`push{reqId,deviceIds,category,hostLabel}`, `ping`, `pong`.

## Client socket — `wss://<relay>/v1/client`

Browsers cannot set headers, so the first frame authenticates (5 s deadline).
`Origin`, when present, must equal the relay's public origin.

- `{"t":"auth","v":1,"mode":"invite","hostId","inviteToken"}` → relay creates a
  **pending** device and answers `{"t":"auth-ok","deviceId","deviceSecret","hostOnline"}`.
  The device becomes permanent only after the host sends `pair-commit`; if the
  socket closes first, the pending device is dropped.
- `{"t":"auth","v":1,"mode":"resume","hostId","deviceId","deviceSecret"}` → `{"t":"auth-ok","hostOnline"}`.

Then `data{d}` flows both ways; the relay adds `presence{hostOnline}` when the
host comes or goes. Credentials never appear in URLs.

Web Push (P4): resume `auth-ok` carries `pushKey` (the relay's VAPID public
key). A device registers or clears its browser subscription with
`{"t":"push-subscribe","subscription":{endpoint,keys:{p256dh,auth}}|null}` and
gets `push-subscribed{ok}`; endpoints must be https. The host asks for a push
with `push{reqId,deviceIds,category:"attention"|"completed"|"failed",hostLabel}`
only for paired devices that are not connected; the relay sends
`{category,hostLabel}` (RFC 8291 encrypted, VAPID signed) and drops
subscriptions the push service reports gone (404/410). No session content is
ever part of a push.

## Close codes

| Code | Meaning |
|---|---|
| 4400 | protocol error |
| 4401 | bad credentials |
| 4403 | device revoked |
| 4404 | host offline |
| 4408 | peer disconnected |
| 4409 | superseded by a newer host socket with the same identity |
| 4413 | frame too large |
| 4429 | rate / connection / buffer limit |

## Limits

1 MiB per frame; 512 KiB per RPC plaintext; 8 concurrent device connections
per host; invite TTL 10 min, 5 attempts; unauthenticated sockets close after
5 s; app-level ping every 20 s, peer declared dead after 60 s; a socket whose
send buffer exceeds 4 MiB is closed with 4429 (the client resyncs by cursor).

## Pairing link (QR)

`https://<relay>/app/#pair=<b64url(JSON)>` with
`{v:1, r:relayOrigin, h:hostId, hl:hostLabel, k:HS.pub, i:inviteToken, c:pairingCode, e:expiresAtMs}`.

The fragment is never sent to the server, so the relay only learns
`inviteToken` (via the auth frame), never `pairingCode`. Clients must check
`h == hostId(k)` and clear the fragment with `history.replaceState`.

## E2EE handshake (inside `data.d`)

Keys: host static `HS`, device static `DS`, per-connection ephemerals `HE`/`DE`,
32-byte nonces `n_d`/`n_h`.

1. device → `{"t":"hello","v":1,"de":DE.pub,"ds":DS.pub,"n":n_d}`
2. host → `{"t":"ready","v":1,"he":HE.pub,"n":n_h}`
3. both:
   - `dh1 = X25519(DE, HS)`, `dh2 = X25519(DE, HE)`, `dh3 = X25519(DS, HE)` (all-zero results rejected)
   - `th = SHA-256("ccem-relay-e2ee/v1" ‖ utf8(hostId) ‖ HS.pub ‖ DS.pub ‖ DE.pub ‖ HE.pub ‖ n_d ‖ n_h)`
   - `okm = HKDF-SHA256(ikm = dh1‖dh2‖dh3, salt = th, info = "ccem/v1/keys", L = 64)`;
     `k_d2h = okm[0..32]`, `k_h2d = okm[32..64]`
4. Every later `d` is a base64url string: `XChaCha20-Poly1305(k, nonce = 16×0x00 ‖ u64be(counter), aad = th, JSON)`.
   Each direction starts at counter 0 and advances by exactly one; any failure
   closes the connection.
5. First sealed device message authenticates:
   - pair: `{"type":"auth","mode":"pair","pairingCode","label"}` (one-time, constant-time compare, 5 failures per invite)
   - resume: `{"type":"auth","mode":"resume"}` — the host checks `ds` equals the registered key for the relay-supplied `deviceId`.
   Host answers `{"type":"auth-ok","hostLabel","hostVersion","capabilities"}` or `{"type":"auth-error","code"}`.

## RPC inside the channel

JSON-RPC 2.0 objects, sealed as above. Mutating calls carry
`params.clientRequestId`; the host caches `(deviceId, clientRequestId)` results
for 10 minutes. Pushed notifications (P4) are JSON-RPC notifications without
`id` (`ccem.events`).

MobileDevice allowlist (v1):

- read: `ccem.health`, `ccem.workspace.listSessions`, `ccem.workspace.getSession`,
  `ccem.workspace.getEventPage`, `ccem.workspace.listProjects`, `ccem.environment.list`, `ccem.cron.list`
- write: `ccem.workspace.createSession`, `ccem.workspace.sendInput`,
  `ccem.workspace.respondPermission`, `ccem.workspace.respondPrompt`,
  `ccem.workspace.stopSession`, `ccem.cron.trigger`
- subscribe (P4): `ccem.events.subscribe{runtimeId,afterSeq}` /
  `ccem.events.unsubscribe{runtimeId}`; the host pushes
  `ccem.events{runtimeId,afterSeq,page}` notifications (same page shape and
  cursor as `getEventPage`), at most 4 subscriptions per connection, all
  dropped when the connection closes.

Device `listSessions` returns `{sessions,total}`, newest first, capped by
`limit` (default 50, max 200), each with `title` and `attentionKind`.

Everything else (environment rename/delete, router settings, openSession,
secrets, config writes) is rejected with `-32601`.

## Threat model notes

- The relay sees metadata: host/device ids, connect times, frame sizes.
- The H5 app is served by the relay, so a compromised relay could ship
  malicious JS. For a self-hosted relay the operator is the owner; CSP is
  strict (`script-src 'self'`) and a pinned-origin or native shell is a later option.
- Owner-token leakage lets an attacker register *new* hosts (bandwidth) but
  not replace an existing host, because hosts prove possession of `HS`.
