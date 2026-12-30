# ControlARR

ControlARR is a self-hosted web app, with an Android app, for running a home media server from
one place. It talks to the programs you already run (Sonarr, Radarr, qBittorrent, Gluetun, Plex,
Jellyfin, Proxmox and more than twenty others) and puts their day-to-day controls behind one
interface that works on a phone and on a desktop browser.

It is meant for a home network. It is not a media server, a downloader or an indexer itself, and
it stores none of your media. It only calls the APIs of the services you connect.

ControlARR is source-available under the [PolyForm Strict License 1.0.0](LICENSE): you may read
the code and run it for personal and other non-commercial purposes. See [Licence](#licence).

| Home | Library | Downloads | VPN |
|---|---|---|---|
| ![Home](docs/screenshots/home.png) | ![Library](docs/screenshots/library.png) | ![Downloads](docs/screenshots/downloads.png) | ![VPN](docs/screenshots/vpn.png) |

| Queue across all apps | Pipeline | Now playing | Requests |
|---|---|---|---|
| ![Queue](docs/screenshots/queue.png) | ![Pipeline](docs/screenshots/pipeline.png) | ![Now playing](docs/screenshots/media.png) | ![Requests](docs/screenshots/requests.png) |

| Advisor | Homelab | Containers | Sign-in and container control |
|---|---|---|---|
| ![Advisor](docs/screenshots/advisor.png) | ![Homelab](docs/screenshots/homelab.png) | ![Containers](docs/screenshots/containers.png) | ![Settings](docs/screenshots/settings-security.png) |

On a wide screen the same app uses a sidebar and several columns:

![Home on a desktop](docs/screenshots/home-desktop.png)

The rest of the screenshots are in [docs/screenshots](docs/screenshots). All of them show the
demo data that ships with the project (`pnpm mock`), not a real server; they are produced by
`scripts/screenshots.mjs`.

## Contents

- [What it does](#what-it-does)
- [Supported services](#supported-services)
- [Choosing a setup](#choosing-a-setup)
- [Install with Docker Compose](#install-with-docker-compose)
- [Install on Linux without Docker](#install-on-linux-without-docker)
- [Install on Proxmox VE](#install-on-proxmox-ve)
- [First steps](#first-steps)
- [Signing in and the password](#signing-in-and-the-password)
- [Container control](#container-control)
- [Settings reference](#settings-reference)
- [Updating](#updating)
- [Backup, restore and moving](#backup-restore-and-moving)
- [Removing ControlARR](#removing-controlarr)
- [Android app](#android-app)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [Licence](#licence)

## What it does

**Home.** VPN state with a leak check, a live graph of download and upload speed, pause and
resume for all downloads, what airs next, what was imported recently, health warnings and disk
space. The cards can be reordered or hidden.

**Library (Sonarr, Radarr, Lidarr, Readarr).** A grid or list of everything you have, with
search, sorting and filters. Detail pages with seasons and episodes, monitoring switches,
automatic and interactive search (with the reason a release was rejected written out), adding,
editing and deleting. A calendar, the queue, history, the wanted list with bulk search, a mass
editor and the logs of each app.

**Downloads (qBittorrent, Transmission, Deluge, SABnzbd, NZBGet).** One view for every client:
the live list with state filters, pause, resume and delete (swipe on a phone), priorities, speed
limits and the alternative speed mode. Add magnets, URLs, `.torrent` and `.nzb` files. For
qBittorrent also files, trackers and RSS rules. A combined queue joins each item in Sonarr or
Radarr to its download and says why a stuck one is stuck.

**VPN (Gluetun).** Whether the VPN is up, the public IP address and its country, the forwarded
port, and whether qBittorrent is really using the VPN: same network, same public address. One
button reconnects the VPN from inside the container, which does not disturb qBittorrent. Alerts
for VPN down, an address leak, and qBittorrent losing its connection to Gluetun.

**Indexers (Prowlarr, Jackett).** Search every indexer at once and send a result to a download
client. Indexer health, statistics and history.

**Media servers (Plex, Jellyfin, Audiobookshelf, Tautulli).** Who is watching what, on which
device, direct play or transcode and why. Stop a stream, start a library scan, see what was
added recently.

**Requests and subtitles (Overseerr, Jellyseerr, Bazarr).** Approve or decline requests, browse
and request new titles, search for missing subtitles.

**Pipeline.** Follows each recent download through its stages (requested, grabbed, downloaded,
imported, subtitled, available, watched) and shows the stage where it failed and why.

**Server (Proxmox VE, Portainer, TrueNAS, Glances, Uptime Kuma, Pi-hole, AdGuard Home, Tdarr,
Immich, Cloudflare).** Host load and uptime, virtual machines and containers with start, stop
and reboot, storage, disk health, backups, monitor status, DNS blocking with a timed pause, and
a read-only check of which host names your Cloudflare tunnels expose.

**Container control.** Optional. Shows the health of your Docker containers, restarts one, and
re-creates qBittorrent after Gluetun was re-created. See [Container control](#container-control)
before turning it on.

**Advisor.** A list of suggestions worked out from what ControlARR can see, each with the
evidence for it: a disk that is filling up, backups that are missing, an admin page that is
public, a VPN that keeps dropping. Nothing is changed automatically. An optional weekly summary
goes to Telegram. An optional "AI ideas" feature can send a short, anonymous summary (service
types, versions and counts; no addresses, names or titles) to Claude with your own Anthropic API
key. It shows exactly what would be sent and sends only when you press the button.

**Alerts.** An activity feed in the app, and Telegram messages for the events you choose. Sonarr,
Radarr and the other apps can push their events to ControlARR so they arrive immediately.

**Search.** <kbd>Ctrl</kbd>+<kbd>K</kbd> (or the search button) finds anything in your libraries
and offers actions such as "search indexers for…" or "add to Sonarr".

**Design.** Dark, black (for OLED screens) and light themes. The colours are chosen to be safe
for red-green colour blindness, and every status is shown with a shape, an icon and a word,
never by colour alone. The layout adapts from a phone to a wide desktop. When the server cannot
be reached the app keeps showing the last known state.

## Supported services

| Area | Services |
|---|---|
| Libraries | Sonarr, Radarr, Lidarr, Readarr |
| Torrent clients | qBittorrent (4.x and 5.x), Transmission, Deluge |
| Usenet clients | SABnzbd, NZBGet |
| VPN | Gluetun |
| Indexers | Prowlarr, Jackett, Autobrr |
| Media servers | Plex, Jellyfin, Audiobookshelf, Tautulli |
| Requests and subtitles | Overseerr, Jellyseerr, Bazarr |
| Server and network | Proxmox VE, Portainer, TrueNAS, Glances, Uptime Kuma, Pi-hole (v6), AdGuard Home, Cloudflare (read-only) |
| Media processing | Tdarr, Immich |
| Docker | Through the ControlARR helper, see [Container control](#container-control) |

Where to find each service's API key, and the extra setup that Gluetun, Proxmox, Cloudflare and
Telegram need, is in [docs/SERVICES.md](docs/SERVICES.md).

## Choosing a setup

ControlARR is one program. It can run in three ways, and the difference between them is only
whether it can control Docker containers and where it does that from.

| | Setup | Container control | Use it when |
|---|---|---|---|
| 1 | **Docker, same machine.** ControlARR runs in Docker on the machine that also runs your media containers. | Available, off until you turn it on | Everything is on one Docker host. |
| 2 | **Helper on another machine.** ControlARR runs anywhere (Docker or not). A small helper runs on the machine with your media containers and is paired with a one-time code. | Available, off until you turn it on | ControlARR and your containers are on different machines. |
| 3 | **No Docker.** ControlARR runs as a systemd service. | Not available; the Containers page and its buttons are hidden | You do not use Docker, or you do not want ControlARR near it. |

Everything except container control works the same in all three: ControlARR reaches Sonarr,
qBittorrent and the rest over the network through their own APIs.

You can start with setup 3 and add a helper later without reinstalling.

## Install with Docker Compose

Requirements: Docker Engine with the Compose plugin, on a 64-bit x86 or ARM machine.

1. Make a folder and download the Compose file and the helper script into it:

   ```bash
   mkdir -p /opt/controlarr && cd /opt/controlarr
   curl -fsSLO https://github.com/himtec/ControlARR/releases/latest/download/compose.yml
   curl -fsSLO https://github.com/himtec/ControlARR/releases/latest/download/manage.sh
   chmod +x manage.sh
   ```

2. Start it:

   ```bash
   docker compose up -d
   ```

3. Choose the login password. Nobody can sign in before you do this:

   ```bash
   docker compose exec controlarr controlarr set-password
   ```

4. Open `http://<address of this machine>:8455` and sign in.

Nothing needs to be configured to get this far. Settings such as the port, your time zone and
the networks that may connect go in a file named `.env` next to `compose.yml`; see the
[settings reference](#settings-reference). The image is `ghcr.io/himtec/controlarr`.

Settings, the encryption key and the event history are stored in the `data` folder next to the
Compose file. Inside the container the web server runs as user 1000, not as root.

To use [container control](#container-control) on this machine, the Docker socket has to be
mounted into the container. That is a commented-out line in `compose.yml`; the section below
explains what it means before you remove the `#`.

## Install on Linux without Docker

Requirements: a Linux system with systemd (Debian, Ubuntu, Fedora, Arch and their relatives), on
x86-64 or ARM. Around 200 MB of disk space and 150 MB of memory.

```bash
curl -fsSL https://github.com/himtec/ControlARR/releases/latest/download/install.sh -o install.sh
sudo bash install.sh
```

The installer asks for the port, the networks that may open ControlARR (it suggests the network
the machine is on) and the login password, and then:

- puts the program in `/opt/controlarr` (each version in its own folder under `releases`);
- installs Node.js 22 into `/opt/controlarr/node` if the system has no Node.js 22 or newer. The
  download comes from nodejs.org and is checked against its published checksum;
- creates a user named `controlarr` that cannot log in, and runs the server as that user;
- keeps settings in `/etc/controlarr/controlarr.env` and data in `/var/lib/controlarr`. The data
  folder, with the encryption key in it, can only be read by the `controlarr` user;
- installs and starts a systemd service named `controlarr`, with systemd's sandboxing turned on
  where the system supports it (read-only system files, no access to `/home`, private `/tmp`);
- installs the `controlarr` command.

```text
controlarr status            version and whether the service is running
controlarr logs              recent log lines
controlarr restart
controlarr set-password      set or reset the login password
controlarr update            update, with automatic roll-back if the new version fails
controlarr backup            save settings and data
controlarr uninstall         remove the program, keep settings and data
```

To install without any questions, for example from a provisioning script:

```bash
sudo bash install.sh --yes --port 8455 --networks 192.168.1.0/24 --password-file /root/controlarr-password
```

`bash install.sh --help` lists every option. The release file can also be downloaded by hand
(`controlarr.tar.gz` and its `.sha256` from the releases page) and installed with
`sudo bash install.sh --tarball controlarr.tar.gz`, which needs no internet access apart from
Node.js.

## Install on Proxmox VE

`proxmox.sh` creates a small unprivileged container (LXC) on a Proxmox host and installs
ControlARR in it. Run it in the shell of the Proxmox host, as root:

```bash
curl -fsSL https://github.com/himtec/ControlARR/releases/latest/download/proxmox.sh -o proxmox.sh
bash proxmox.sh
```

It asks whether ControlARR should run **without Docker** (the default: a systemd service, 512 MB
of memory, 4 GB of disk) or **with Docker** (1 GB, 8 GB), and then for the container's ID, name,
network address, storage and the login password. Every question has a default worked out from
the host: the next free ID, the bridge that carries the default route, the first storage that
can hold container disks, and the host's own network as the network allowed to connect.

Before anything is created it prints a summary of all of it and waits for a `y`. It creates one
new container and changes nothing else: no existing container or virtual machine, and no setting
of the host. `bash proxmox.sh --dry-run` prints the summary and stops.

To update later, from the Proxmox host:

```bash
bash proxmox.sh update <container ID>
```

The container does not run your media apps, so [container control](#container-control) is
reached by installing a helper on the machine that does (setup 2).

## First steps

1. **Sign in** with the password you chose during the install.
2. **Add your services** under Settings → Add service. Each one needs its address and usually an
   API key; [docs/SERVICES.md](docs/SERVICES.md) says where to find them. The **Test** button
   reports the version it found, or what is wrong in plain words. **Find** can scan your network
   for known apps on their usual ports, and **Dashy** can read a Dashy configuration file; in
   both cases you still review each service and enter its key yourself.
3. **Link Gluetun to qBittorrent** (done automatically if you have one of each) so the VPN page
   can check for leaks.
4. Optionally set up **Telegram** under Settings → Notifications, and **push events** on each
   Sonarr, Radarr, Lidarr and Prowlarr entry so their events arrive without delay.

API keys and passwords of your services are encrypted before they are written to disk and are
never sent back to the browser.

## Signing in and the password

Password login is on by default. It applies to the browser, the Android app, its home-screen
widget and its background checks.

**There is one password and no user names.** ControlARR is a single-household tool; everyone who
knows the password has the same access.

**The first password is set on the server**, not in the browser, so that nobody else on the
network can claim a fresh install before you do. Until a password exists, the web app shows a
page that explains this and nothing else.

| Install | Set or reset the password |
|---|---|
| Docker Compose | `docker compose exec controlarr controlarr set-password` (or `./manage.sh set-password`) |
| Without Docker | `sudo controlarr set-password` |
| Proxmox | `pct exec <container ID> -- /usr/local/bin/controlarr set-password` |

The command asks for the new password twice without showing it. For scripts it also reads a
password from standard input, for example from a file that only root can read:
`sudo controlarr set-password < /root/controlarr-password`. (Do not put the password itself on a
command line; it would end up in the shell history.) With Docker Compose you can instead put a
first password in `.env` as `CONTROLARR_INITIAL_PASSWORD`; it is used once, on a server that has
no password. Keep the file private while it holds a password (`chmod 600 .env`) and remove the
line afterwards.

**Forgot the password?** Run the same command again. It replaces the password and signs every
device out. Nothing else is lost.

**Changing it** when you know the current one: Settings → Sign-in → Change password. Other
devices are signed out; the one you are using stays signed in.

**Wrong guesses are slowed down.** The first two wrong passwords from an address are answered at
once. After that each further wrong guess doubles the wait before the next attempt from that
address is accepted: 1 second, 2, 4, and so on up to 5 minutes. A second counter over all
addresses starts after ten wrong guesses, for the case of guesses spread across many addresses.
Its wait is never longer than 10 seconds, so one device that keeps guessing cannot lock the
others out. Guesses are checked one at a time, so sending many at once does not get around the
wait. A correct login clears the count for that address, and counts are forgotten after 15
quiet minutes. Every failed and successful sign-in is written to the activity feed.

**Sessions.** A browser stays signed in for 30 days after its last use, the Android app for 180
days. Settings → Sign-in lists the signed-in devices and can sign any of them out. The browser
session is a cookie that scripts on the page cannot read (`HttpOnly`) and that the browser does
not send along with requests from other sites (`SameSite=Strict`). The password is stored as a
salted scrypt hash, and sessions as SHA-256 hashes, so neither can be read out of the settings
file.

**Turning the login off.** Possible, for people who put ControlARR behind something else that
already checks who they are: Settings → Sign-in → Require a password (it asks for the password
once more), or `controlarr auth off` on the server. With the login off, anyone on the allowed
networks has full access, and container control switches itself off and cannot be switched on.
`controlarr auth on` turns it back on.

The login is in addition to the network limits, not instead of them: a request from an address
outside the [allowed networks](#settings-reference) is refused before the password is looked at.

ControlARR serves plain HTTP. On a home network that is the normal trade-off, but it means the
password travels unencrypted on that network. If that matters to you, or if you reach ControlARR
from outside, put it behind a VPN such as WireGuard or Tailscale, or behind a reverse proxy that
adds HTTPS. Do not forward its port from the internet.

## Container control

Container control is the one feature that goes beyond calling the APIs of your services. It is
off by default, needs the password login, and is worth understanding before it is turned on.

**What it does.** Exactly four things:

| Action | Detail |
|---|---|
| List containers | Name, image, state and health. Environment variables, which often hold passwords, are not returned. The one exception is the Autoheal container, if you run one: its `AUTOHEAL_*` settings are read so that the Advisor can warn about a restart loop with Gluetun. |
| Check the Gluetun link | Whether qBittorrent's network is the *current* Gluetun container. |
| Restart a container | A plain restart of one container by name. Never ControlARR's own container, and never one on your protected list. |
| Re-attach qBittorrent | Runs `docker compose up -d --force-recreate --no-deps qbittorrent` in your media stack's folder, then checks that qBittorrent is on Gluetun's network and has the same public address. For that last check it runs `wget https://api.ipify.org` inside the Gluetun and the qBittorrent container. Refused while Gluetun is not healthy. |

There is no stop, remove, pull, image update or shell, and no way to pass a Docker command
through. Requests that are not one of the four are answered with "not found".

The re-attach action exists because of how qBittorrent is usually tied to Gluetun
(`network_mode: service:gluetun`): Docker records the *ID* of the Gluetun container, so when
Gluetun is re-created, for example by an update, qBittorrent stays attached to a container that
no longer exists and loses its network until it is re-created as well.

**Why it is a separate process.** Talking to Docker's socket is equivalent to being root on that
machine. ControlARR therefore never opens the socket from its web server. A second process, the
*helper*, is the only part that does, and it offers only the four actions above. The web server
runs as a user without privileges and asks the helper.

**What you are trusting.** With container control on, anyone who can sign in to ControlARR can
restart your containers. And the helper itself is a program with access to Docker; if it had a
serious bug, that access is what would be at stake. If you would rather not have that, leave
container control off. Everything else works without it.

### Setup 1: Docker on the same machine

1. In `compose.yml`, remove the `#` in front of the line that mounts `/var/run/docker.sock`.
2. For the re-attach action, also mount the folder that holds the Compose file of your media
   apps, read-only and **at the same path inside the container as on the host**, for example
   `- /opt/media:/opt/media:ro`. The same path matters because Compose resolves relative paths
   in that file from where it finds it.
3. `docker compose up -d`
4. In ControlARR: Settings → Container control → turn it on.

Inside the container the helper then runs as root and listens on a Unix socket that only the web
server's group can open. It has no network port and needs no token.

Which Compose file, project and service qBittorrent belongs to is read from the labels Docker
Compose puts on the container, so normally nothing has to be configured.

### Setup 2: a helper on another machine

On the machine that runs your media containers, start the helper in one of two ways.

With Docker Compose, using the same `compose.yml` as above:

```bash
docker compose up -d helper
docker compose logs helper        # shows the pairing code
```

Or without a container, as a systemd service:

```bash
sudo bash install.sh helper
```

Either way the helper prints a **pairing code** such as `ABCD-2345`. Then, in ControlARR:
Settings → Container control → Pair a helper, and enter the helper machine's address and the
code.

The code can be used once and for 15 minutes; five wrong attempts cancel it. Pairing gives
ControlARR a long random token that it stores encrypted; the helper keeps only a hash of it.
For a new code run `controlarr helper pair-code` (or `./manage.sh pair-code`) on the helper
machine. `controlarr helper unpair` makes the helper forget every server it was paired with.

The helper listens on TCP port 8456. Keep that port inside your network. You can make the helper
refuse every address except the ControlARR server with `CONTROLARR_HELPER_ALLOWED_IPS`.

### Protected containers

Containers named in `CONTROLARR_HELPER_PROTECTED` (comma separated) are listed but cannot be
restarted. The container that runs the helper is always protected.

## Settings reference

Settings are environment variables. With Docker Compose they go in `.env` next to `compose.yml`
([`docker/.env.example`](docker/.env.example), published with each release as `controlarr.env.example`, has a commented copy of them); without Docker they are in
`/etc/controlarr/controlarr.env`. Restart ControlARR after a change.

**Server**

| Variable | Default | Meaning |
|---|---|---|
| `CONTROLARR_PORT` | `8455` | Port of the web app. |
| `CONTROLARR_ALLOWED_NETWORKS` | all private ranges | Networks that may connect, comma separated, in CIDR form, for example `192.168.1.0/24,100.64.0.0/10`. Empty means `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10` and their IPv6 equivalents. The machine itself (loopback) is always allowed. |
| `CONTROLARR_ALLOWED_HOSTS` | none | Host names you type in the browser besides the IP address, for example `controlarr,controlarr.lan`. IP addresses always work, and so does the machine's own host name in an install without Docker. In Docker, list the name of the Docker host here. |
| `CONTROLARR_AUTH` | unset | `off` forces the password login off, `on` forces it on, whatever is saved in Settings. Unset: on, unless turned off in Settings. |
| `CONTROLARR_INITIAL_PASSWORD` | unset | A first password, used once on a server that has none. `CONTROLARR_INITIAL_PASSWORD_FILE` reads it from a file instead. |
| `CONTROLARR_SECRET` | unset | The key that encrypts stored API keys. Unset: a random key is created in the data folder as `secret.key`, which is the recommended way. |
| `CONTROLARR_DATA` | `/data` in Docker, `/var/lib/controlarr` otherwise | Where settings and data are kept. |
| `TZ` | system time zone (`UTC` with Docker Compose) | Time zone for the weekly summary and for times in messages, for example `Europe/Amsterdam`. |

Docker Compose only: `CONTROLARR_VERSION` (the image tag, `latest` by default) and
`CONTROLARR_IMAGE` (the image name, for a registry mirror).

**Helper**

| Variable | Default | Meaning |
|---|---|---|
| `CONTROLARR_HELPER_PORT` | `8456` | Port the helper listens on (setup 2). |
| `CONTROLARR_HELPER_ALLOWED_IPS` | any | Only these addresses may call the helper. |
| `CONTROLARR_HELPER_PROTECTED` | none | Containers that must never be restarted. |
| `CONTROLARR_HELPER_GLUETUN_CONTAINER` | `gluetun` | Name of the Gluetun container. |
| `CONTROLARR_HELPER_QBIT_CONTAINER` | `qbittorrent` | Name of the qBittorrent container. |
| `CONTROLARR_HELPER_COMPOSE_FILE` | from labels | Compose file of the media stack, if it cannot be read from the qBittorrent container's labels. |
| `CONTROLARR_HELPER_COMPOSE_PROJECT`, `CONTROLARR_HELPER_QBIT_SERVICE` | from labels | Compose project and service name, likewise. |

## Updating

Every update saves your settings and data first, starts the new version, and checks that it
answers. If it does not, the previous version and the saved settings are put back and the
command says so.

| Install | Command |
|---|---|
| Docker Compose | `./manage.sh update` for the latest release, or `./manage.sh update 0.7.0` for a given one |
| Without Docker | `sudo controlarr update`, or `sudo controlarr update --version 0.7.0` |
| Proxmox | `bash proxmox.sh update <container ID>` on the host |

Where the saved copies go: `./backups` next to the Compose file, or `/var/backups/controlarr`.
The newest five are kept.

With Docker Compose, `docker compose pull && docker compose up -d` also works, without the
safety net. If an update through `manage.sh` had to be undone while you were following `latest`,
`.env` is left pointing at the image that was running before (`CONTROLARR_VERSION=previous`);
set it back to `latest` once a fixed release is out.

A helper on another machine is updated the same way, on that machine. A server and a helper of
different versions work together as long as both are 0.6 or newer.

What changed in each release is in [CHANGELOG.md](CHANGELOG.md).

## Backup, restore and moving

Everything ControlARR knows is in its data folder:

| File | Content |
|---|---|
| `config.json` | Your services (their keys encrypted), settings, the usage history behind the Advisor, the password hash and the signed-in sessions |
| `secret.key` | The key that decrypts the stored API keys |
| `events.json` | The activity feed |

`config.json` and `secret.key` belong together: one is useless without the other. Back up the
whole folder. `controlarr backup` (or `./manage.sh backup`) writes it to one archive.

To restore or to move to another machine, install ControlARR there, stop it, replace the data
folder with your copy, and start it again. A copy can be moved freely between a Docker install
and an install without Docker; give the files to user 1000 for Docker
(`chown -R 1000:1000 data`) or to the `controlarr` user otherwise.

**Coming from a version before 0.6** (the ones without a login and with a separate "agent"
container): your `data` folder loads unchanged. Three things are different afterwards.

- The login is on. Set a password with `set-password` as described above; until then the app
  only shows the "no password yet" page.
- An agent you had connected appears as a helper and keeps working with its existing token.
  Container control stays on for you once the password is set. The old agent container can keep
  running, or be replaced by the helper from this release (`docker compose up -d helper`) and
  paired again.
- The lists of protected containers no longer contain built-in names. If you relied on a
  default, add the names yourself (`CONTROLARR_HELPER_PROTECTED` for the helper, and the
  protected list on the Portainer service in Settings).

## Removing ControlARR

| Install | Command |
|---|---|
| Docker Compose | `./manage.sh uninstall` removes the containers and keeps `data`. Add `--purge` to delete data, backups and images too. |
| Without Docker | `sudo controlarr uninstall` removes the program and the service and keeps `/etc/controlarr` and `/var/lib/controlarr`. Add `--purge` to delete those, the backups and the `controlarr` user. |
| Proxmox | Delete the container: `pct stop <ID> && pct destroy <ID> --purge` |

ControlARR changes a few things in the services it is connected to, and only when you ask:
webhooks named "ControlARR" in Sonarr, Radarr, Lidarr, Prowlarr, Overseerr and Jellyseerr if you
enabled push events. Remove those in each app's Connect settings.

## Android app

The Android app is the same interface in an installable package, plus a home-screen widget (VPN
state, public address, speeds, active downloads), notifications, a share target for magnet
links, `.torrent` files and IMDb or TMDB links, and an optional fingerprint lock.

On first start it asks for the address of your ControlARR server and then for the password. It
stores a session token, not the password. The app talks only to your server; there is no cloud
service in between, which also means notifications are fetched by the phone (every 30 seconds
while the app is open, about every 15 minutes in the background) rather than pushed. Telegram
remains the instant channel.

Installing, building it yourself and the limits of background work are covered in
[docs/ANDROID.md](docs/ANDROID.md).

## Security

A short version; [SECURITY.md](SECURITY.md) has the details and says how to report a problem.

- **Network limit first.** A connection from an address outside `CONTROLARR_ALLOWED_NETWORKS` is
  refused before anything else is looked at.
- **Then the login**, for everything except the health check, the sign-in page itself and
  incoming webhooks (which carry their own secret in the address).
- **Protection against other websites.** Requests with an unknown `Host` header are refused
  (DNS rebinding), and requests that change something need a custom header and a matching
  `Origin` (cross-site request forgery).
- **Your services' credentials** are encrypted on disk with AES-256-GCM and never returned to
  the browser. ControlARR forwards requests only to the services you configured, and for
  services whose own API would hand out passwords it forwards nothing directly.
- **Docker** is reachable only through the helper and its four fixed actions.
- **No telemetry.** ControlARR contacts only the services you add, plus Telegram, Cloudflare and
  Anthropic if you set those features up yourself. SECURITY.md lists every outside address.

ControlARR is built for a home network and has not had an independent security review. Do not
expose it to the internet directly.

## Troubleshooting

| What you see | What to do |
|---|---|
| "No password has been set yet" | Set one on the server; see [Signing in and the password](#signing-in-and-the-password). |
| "Too many wrong passwords. Try again in …" | Wait for the time shown. If you forgot the password, reset it on the server; that does not need a wait. |
| "Forbidden: your network is not allowed" | The device's address is outside `CONTROLARR_ALLOWED_NETWORKS`. Add its network and restart. Through a VPN or a reverse proxy the request arrives from that machine's address, not the device's. With Docker, a browser on the Docker host itself arrives from Docker's own bridge network (an address such as `172.18.0.1`), and with rootless Docker every device does; add `172.16.0.0/12` to the list in those cases. The refused address is in the log (`./manage.sh logs`). |
| "Unknown host name" | You opened ControlARR by a name it does not know. Add the name to `CONTROLARR_ALLOWED_HOSTS`. IP addresses always work. |
| Signed out again and again in the browser | The browser is blocking or clearing cookies for the site, or the server's data folder is not writable (see the log). |
| The Containers page is missing | Container control is off, the login is off, or no helper is connected. See Settings → Container control. |
| Container control cannot be switched on | It needs the password login to be on and a password to be set. |
| "No helper is running on this machine" | The Docker socket is not mounted into the ControlARR container, or the container was not re-created after you changed `compose.yml`. Run `docker compose up -d`. |
| Pairing says "no pairing code waiting" or "expired" | Codes last 15 minutes and work once. Make a new one with `controlarr helper pair-code` on the helper machine. |
| Pairing or the Containers page says "Forbidden" | The helper only accepts the addresses in `CONTROLARR_HELPER_ALLOWED_IPS`. Check the address of the ControlARR server. |
| Re-attach says the Compose file cannot be seen | Mount the folder with your media stack's Compose file into the helper's container at the same path (see setup 1, step 2). |
| Re-attach says "Gluetun is not healthy yet" | Intended. qBittorrent is not re-created while Gluetun is still starting. Wait and try again. |
| A service test says "login failed" or "unauthorised" | Check the key or password. qBittorrent bans an address for a while after repeated failures. |
| "ControlARR does not pass this request on to …" | Intended. The browser may only make the calls to a service that the web app itself uses; settings, backups and other places where a service hands out its own keys are closed. |
| "The address or type changed. Enter the API key or password again" | Intended. A saved key is only ever sent to the server it was saved for, so after changing a service's address you type its key or password once more. |
| Push events cannot be enabled | You opened ControlARR as `localhost`. Use the address that Sonarr and the others can reach it at. |
| Proxmox: "self-signed certificate" | Edit the service and tick "Accept self-signed certificate". |
| Telegram test fails with a timeout | The machine needs outgoing HTTPS to `api.telegram.org`. |
| The service does not start without Docker | `controlarr logs`. A port that is already in use and a data folder that is not owned by `controlarr` are the usual causes. |
| Phone app: "Cannot reach ControlARR" | The phone is not on a network that can reach the server, or the address changed. Change it under More → Android app. |

More per-service notes are at the end of [docs/SERVICES.md](docs/SERVICES.md).

## Development

Requirements: Node.js 22 or newer and pnpm 10 or newer.

```bash
pnpm install
pnpm dev          # fake services, the server with demo data, and the web app at http://localhost:5173
pnpm test         # all tests
pnpm typecheck
pnpm build        # the web app and the server bundle
pnpm release      # the release file for installs without Docker, in ./release
```

`pnpm dev` turns the login off for the development server and fills it with demo services that
point at `apps/mock`, a program that imitates every supported service with made-up data. The
mock can act out VPN problems:

```bash
curl -X POST 'http://127.0.0.1:18000/mock/scenario?vpn=leak'    # or: down, detached, ok
```

| Folder | Content |
|---|---|
| `apps/gateway` | The server: request checks, login, encrypted settings, the proxy to your services, monitoring and alerts. `src/helper` is the Docker helper. |
| `apps/web` | The web app (React, Vite, Tailwind CSS). |
| `apps/mobile` | The Android app (Capacitor): widget, background checks, share target. |
| `apps/mock` | Imitations of the supported services, for development, tests and screenshots. |
| `packages/shared` | Types shared by the server and the web app. |
| `install`, `docker` | The installers, the Compose file and the update scripts. |
| `scripts` | Build scripts and `check-private.mjs`, which runs before every commit and in CI and refuses secrets, private addresses and personal details. |
| `docs` | [Architecture](docs/ARCHITECTURE.md), [connecting services](docs/SERVICES.md), [the Android app](docs/ANDROID.md). |

The Docker image is built from the `Dockerfile` in the repository root:
`docker build -t controlarr .`

## Licence

ControlARR is released under the [PolyForm Strict License 1.0.0](LICENSE). In short, and without
replacing the licence text: you may use it for any non-commercial purpose, including personal
use and use by charities, schools and public bodies. The licence does not allow making changes
to it or new works based on it, or distributing it, and it does not cover commercial use. The
source is published so that you can read what you run; this is a source-available project, not
an open-source one.

Required Notice: Copyright © 2026 himtec (https://github.com/himtec)

Bug reports are welcome as issues. Because of the licence, code contributions can only be
accepted by prior arrangement; please open an issue before writing a patch.

The packages ControlARR is built from are listed with their licences in
[THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).

ControlARR is an independent project. It is not affiliated with or endorsed by the projects and
companies whose software it connects to; their names are used only to say what it works with.
