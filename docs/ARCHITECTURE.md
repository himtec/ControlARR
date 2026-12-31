# Architecture

How ControlARR is put together, for people who want to read the code. For what it
does and how to install it, see the [README](../README.md).

## Overview

```text
 browser / Android app
        │  HTTP, port 8455
        ▼
 ┌──────────────────────────────────────────┐        ┌──────────────────────┐
 │ server (apps/gateway)                    │        │ helper               │
 │  request checks → login → routes         │ fixed  │ (apps/gateway/src/   │
 │  encrypted settings (config.json)        │ list of│  helper)             │──► Docker socket
 │  proxy to your services                  │ four   │ runs as root,        │
 │  monitor → events → Telegram             │ calls  │ separate process     │
 │  serves the web app (apps/web)           │───────►│                      │
 └───────────────┬──────────────────────────┘        └──────────────────────┘
                 │ each service's own API
                 ▼
   Sonarr, Radarr, qBittorrent, Gluetun, Plex, Proxmox, …
```

There is one program. `apps/gateway/src/main.ts` looks at its first argument and becomes the web
server (`serve`, the default), the helper (`helper`), the two together under a small supervisor
(`supervise`, used by the Docker image), or a one-off command (`set-password`, `auth`,
`helper pair-code`). A build bundles it with all of its dependencies into a single file,
`controlarr.mjs`, which is what both the Docker image and the release file contain.

The web app is a static single-page application. The server sends it as files; it then talks to
the server's `/api`. It never talks to your services directly, and it never sees their
credentials.

## The server

**Request checks** (`guards.ts`) run first on every request: the allowed-networks list, the
`Host` header check and the cross-site check. Then **login** (`auth.ts`): a request to `/api`
needs a session cookie or bearer token unless the path is one of the few open ones.

**Settings** (`store.ts`) live in one JSON file, `config.json`, written atomically (to a
temporary file, then renamed). Service credentials are encrypted with AES-256-GCM (`crypto.ts`)
under a key from `secret.key`. The same file holds a small key-value area for feature settings,
the usage history that the Advisor reads, and the login data (password hash, session hashes).
The activity feed is a second file, `events.json`. There is no database.

**Talking to services** (`upstream.ts`, `services/`). Each supported service type has an adapter
that knows how to authenticate (API key header, login cookie, token) and how to test the
connection. The web app reaches a service in one of two ways:

- *Pass-through*: `/api/i/<instance id>/<path>` is forwarded to the service with its credential
  added. `passthrough-policy.ts` decides what may be forwarded. It is an allow-list: each
  service type names the calls the web app makes, by method and path, and everything else is
  refused. A new page that needs another call must add it there. For the
  helper, only its four routes are allowed.
- *Normalised routes* (`features/`): the server calls the service and returns a shape the web
  app understands, the same for every download client, for example. This is how the app reaches
  the services that pass-through refuses.

**Monitoring** (`monitor.ts`) polls on two timers: every few seconds for the VPN state and the
download speed, every fifteen seconds or so for health. It compares each result with the
previous one and turns changes into events ("VPN down", "service unreachable", "import
failed"). Services can also push events through webhooks (`webhooks.ts`), which ControlARR
registers in Sonarr and the others on request. Events go to the activity feed and, depending on
the rules in Settings, to Telegram (`notifier.ts`).

**Advisor** (`advisor.ts`) is a set of rules over the data the server already collects. Each
rule returns a suggestion with the evidence that triggered it. A daily sample of a few numbers
(free disk space, failed imports, VPN drops) gives the rules a history to look at.

## The helper

`apps/gateway/src/helper/helper.ts`. It talks to the Docker Engine API over the Unix socket for
listing, inspecting and restarting, and runs the `docker compose` command for the one operation
the API has no single call for: re-creating the qBittorrent service from its Compose file. Which
file, project and service that is, it reads from the labels Docker Compose puts on the
container.

Its HTTP interface is the constant `ROUTES` near the bottom of that file, and nothing else:

| Request | Purpose |
|---|---|
| `GET /v1/containers` | List containers |
| `GET /v1/coupling` | Is qBittorrent attached to the current Gluetun container |
| `POST /v1/actions/restart/<name>` | Restart one container |
| `POST /v1/actions/recreate-qbittorrent` | Re-create qBittorrent and verify |

plus `GET /health` and, in remote mode, `POST /v1/pair`.

It runs in one of two modes:

- **Local.** It listens on a Unix socket (`/run/controlarr/helper.sock`) that only the server's
  group may open. The server finds the socket, and shows the switch for container control in
  Settings. This is what the Docker image does when the Docker socket is mounted:
  `supervise.ts` starts the helper as root and the server as user 1000, as two processes.
- **Remote.** It listens on TCP 8456. `PairState` keeps a one-time code and the hashes of the
  tokens it has handed out in `helper.json`. The server stores its token like any other service
  credential. A fixed token from the environment (`CONTROLARR_HELPER_TOKEN`, or the older
  `AGENT_TOKEN`) is still accepted, which keeps helpers from before pairing working.

To the server, a helper is a service instance of type `agent` (the name is kept so that
existing settings load). `features/containers.ts` holds the switch; while it is off, or the
login is off, `upstream.ts` refuses every call to a helper, and the monitor skips it.

## The web app

`apps/web`: React 19, Vite, Tailwind CSS 4, TanStack Query for server state. Pages are in
`src/pages`; larger optional areas (downloads, requests, server, pipeline, Android) are feature
modules in `src/features` that register their own routes, navigation entries and Home cards, so
that an area only appears when a matching service is connected.

Server data is cached in `localStorage`, which is how the app can show the last known state when
the server is unreachable. The cache is cleared on sign-out.

`src/components/auth-gate.tsx` wraps the whole app: it asks `/api/auth/status` and shows the
sign-in page, the "no password yet" page, or the app.

## The Android app

`apps/mobile` is a Capacitor project: the web app in a WebView, with native code for the things
a WebView cannot do (the widget, background checks with WorkManager, share targets). See
[ANDROID.md](ANDROID.md).

## Tests

`pnpm test` runs the server's tests (`apps/gateway/test`) and the web app's (`apps/web/test`)
with Vitest. The server tests start real HTTP servers on random ports: the ControlARR server,
and small fakes of the services it talks to. `auth.test.ts` covers the login, the network
limits, container control and loading settings from older versions; `helper.test.ts` covers the
helper's action list, pairing and the local socket.

`apps/mock` is a larger imitation of every supported service with made-up data. It backs
`pnpm dev` and the screenshots in the README.

## Releases

- `pnpm build` builds the web app and bundles the server.
- `pnpm release` puts both, with the installer and the `controlarr` command, into
  `release/controlarr.tar.gz` and writes its checksum.
- The `Dockerfile` runs the same two build steps and adds the Docker command-line client, which
  the helper needs for `docker compose`.
- Pushing a tag `v<version>` starts `.github/workflows/release.yml`. It checks that the tag
  matches `APP_VERSION`, runs the tests, builds the release files, builds the image for
  `amd64` and `arm64`, pushes it to `ghcr.io/himtec/controlarr` as `<version>` and `latest`,
  and then publishes the GitHub release with the files attached.
- `scripts/third-party-licenses.mjs` regenerates `THIRD-PARTY-LICENSES.md` from the installed
  dependencies.
- `scripts/check-private.mjs` runs as a Git hook (`.githooks`) and in CI. It refuses commits
  that contain secrets, non-example private addresses, personal e-mail addresses, an author
  other than the project's, or generated-by lines.
