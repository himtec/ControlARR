# Security

## Reporting a problem

Please do not open a public issue for a security problem. Use GitHub's private reporting
instead: on the repository page, **Security → Report a vulnerability**. Say what you found, how
to reproduce it and which version you used (`controlarr version`, or Settings → About).

This is a project maintained in spare time. Reports are read and answered, but there is no
guaranteed response time and no bug bounty.

Only the latest release receives fixes.

## What ControlARR is designed for

ControlARR is meant to run on a home network, reached from that network or through a VPN into
it. It holds the API keys of your media services and can, if you turn that on, restart Docker
containers. It has not had an independent security review. Do not expose it to the internet.

The rest of this document describes what protects it, so that you can judge whether that is
enough for your network.

## Layers, in the order a request meets them

1. **Allowed networks.** The TCP peer address must be inside `CONTROLARR_ALLOWED_NETWORKS`
   (default: the private address ranges and the range used by mesh VPNs). Anything else gets
   `403` before any other processing. ControlARR does not read `X-Forwarded-For`, so the address
   cannot be faked with a header; the other side of that is that behind a reverse proxy every
   request appears to come from the proxy.
2. **Host name.** The `Host` header must be an IP address, the machine's own name, or a name
   listed in `CONTROLARR_ALLOWED_HOSTS`. This stops DNS-rebinding attacks, where a website makes
   a browser on your network call ControlARR under the website's own name.
3. **Cross-site requests.** Requests that change something must carry the header
   `X-ControlARR: 1`, and if the browser sent an `Origin` it must match the address ControlARR
   was opened at. No cross-origin access is ever granted. A page on another site therefore
   cannot make your browser change anything.
4. **Login.** Everything under `/api` needs a session, except: the health check (returns only
   "ok" and the version), the login status and the login itself, and incoming webhooks, which
   are authenticated by a random token in their address.

The only request that skips the first two checks is `GET /api/health`.

## The login

- One password. It is stored as a scrypt hash (N = 32768, a random salt per password).
- The first password, and any reset, can only be set on the server: with the
  `controlarr set-password` command, or with `CONTROLARR_INITIAL_PASSWORD` on a server that has
  no password yet. There is no "set up your account" page for whoever gets to a new install
  first, and no reset link.
- Wrong guesses are slowed down per address (two free, then 1 s, 2 s, 4 s … up to 5 minutes) and
  across all addresses after ten (a wait of at most 10 seconds, so that one device cannot lock
  the others out). Passwords are checked one at a time, so a burst of parallel guesses gains
  nothing. The same counter covers the two places in Settings that ask for the password again. Sign-ins and wrong passwords are written to the activity feed.
- A browser session is a random 256-bit token in a cookie with `HttpOnly` and `SameSite=Strict`.
  The Android app sends its token in an `Authorization` header. The server stores only SHA-256
  hashes of tokens. Sessions end after 30 days without use (browser) or 180 days (app), when
  signed out, and all at once when the password is reset on the server.
- Changing the password in Settings needs the current password and ends every other session.
- The cookie is not marked `Secure`, because ControlARR serves plain HTTP. On an untrusted
  network, put it behind a VPN or a reverse proxy with HTTPS.
- Pictures in the Android app are loaded by `<img>` tags, which cannot send a header. For those
  the app uses a separate token derived from the session. The server accepts it only for `GET`
  requests for a picture (cover art and posters), and only returns the answer if it is an image.

The login can be turned off. Then the first three layers are all that is left, and container
control is disabled.

## Stored credentials

API keys and passwords of connected services are encrypted with AES-256-GCM before they are
written to `config.json`. The key is `secret.key` in the data folder (or `CONTROLARR_SECRET`).
Both files are created with mode `0600`, and the data folder with mode `0700`, owned by the user
the server runs as. Credentials are never included in anything sent to the browser; the settings
page only learns whether one is saved.

Someone who can read the data folder has the key and the encrypted values, and therefore your
services' credentials. Protect backups of it accordingly.

## Requests to your services

The server forwards requests only to the addresses of services you have added; it is not a
general proxy. What the browser may ask it to forward is an allow-list of the calls the web app
makes, by method and path: for the *arr apps the library, queue, history, calendar, search,
command, log and (in Prowlarr) indexer calls; the torrent and transfer calls of qBittorrent;
pictures from Plex, Jellyfin, Audiobookshelf and Tautulli; and pausing a Tdarr worker. Nothing
else is forwarded: not the settings, host configuration, notifications or backups of an *arr
app, and not the "test" and "save" calls of its download clients and connected apps. For every
other service (the other download clients, Jackett, Autobrr, Portainer, Pi-hole, AdGuard Home,
TrueNAS, Proxmox and the rest) the web app uses ControlARR's own narrower routes. A path may
only contain plain characters; anything that could be read in two ways (dot segments, encoded
characters, spaces, semicolons, backslashes) is refused before the rules are applied. A
forwarded answer is marked so that a browser will not run it as a page of ControlARR.

What remains open is what the pages need. In particular the Prowlarr page reads the indexer
list as Prowlarr returns it and saves an indexer back when you switch it on or off. Current
Prowlarr versions mask the secrets in that list; very old ones may not.

Access decisions (login, the write check, which paths are open) are made on the route the
server matched, never on the text of the URL, so writing a path in an unusual way does not
change what is required.

A saved key or password is only ever sent to the server it was saved for. Testing or saving a
service with a different address or type requires the key to be typed again.

## Container control

Access to the Docker socket is equivalent to root on that machine. ControlARR keeps it out of
the web server:

- The web server runs as an unprivileged user (uid 1000 in the Docker image, `controlarr` in a
  systemd install) and never opens the Docker socket.
- A separate helper process is the only part that does. It accepts four requests (list
  containers, check the Gluetun link, restart a named container, re-create qBittorrent) and
  answers everything else with `404`. Container names are validated against a strict pattern,
  and no part of a request is passed to a shell.
- Re-creating qBittorrent runs one fixed command (`docker compose up -d --force-recreate
  --no-deps` for the qBittorrent service) and then, to compare public addresses, the fixed
  command `wget https://api.ipify.org` inside the Gluetun and the qBittorrent container.
- The helper never restarts its own container or a container on the protected list, and does
  not return container environment variables. The one exception is the `AUTOHEAL_*` settings of
  an Autoheal container, which the Advisor uses to warn about a restart loop with Gluetun.
- In the Docker image the web server's user is chosen so that it is neither the owner nor in the
  group of the mounted Docker socket.
- On the same machine the helper listens on a Unix socket readable only by the web server's
  group: no network port, no token.
- On another machine it listens on TCP 8456 and requires a token obtained by pairing. A pairing
  code is 8 characters from a 32-character alphabet, valid for 15 minutes, for one use, and is
  cancelled after five wrong attempts. The helper stores only a hash of each token. It can be
  limited to the server's address with `CONTROLARR_HELPER_ALLOWED_IPS`. The connection is plain
  HTTP, so keep it inside your network.
- Container control is off by default, can only be on while the password login is on, and is
  switched off again when the login is switched off.

What remains: with container control on, a person who is signed in can restart containers, and
the helper is a root-equivalent program whose safety rests on the short list above being
implemented correctly.

## Installers

- `install.sh` verifies the release file against its published SHA-256 checksum, and the Node.js
  download against the checksum file from nodejs.org. Both checks protect against a damaged
  download; they do not protect against a compromised download site, since the checksum comes
  from the same place.
- The systemd service runs with `NoNewPrivileges`, an empty capability set, and, where the
  system supports it, a read-only view of the file system outside its data folder.
- `proxmox.sh` creates an unprivileged container and changes nothing else on the host.

## Outgoing connections

The server contacts the services you add. Beyond that it contacts:

- `api.telegram.org`, if you set up Telegram alerts;
- `api.cloudflare.com`, if you add Cloudflare as a service;
- `api.anthropic.com`, only when you press the button of the optional "AI ideas" feature, with
  your own key.

Two more addresses are contacted by other parts, not by the server: your browser loads poster
images for the Discover page from `image.tmdb.org` when Overseerr or Jellyseerr is connected,
and the re-attach action asks `api.ipify.org` for the public address from inside your Gluetun
and qBittorrent containers.

ControlARR sends no usage data anywhere and does not check for updates by itself.
