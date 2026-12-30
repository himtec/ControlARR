# Connecting your services

Services are added under **Settings → Add service**. Each needs the address ControlARR can reach
it at and, usually, a key or a login. This page says where to find those, and covers the few
services that need some setup of their own.

The addresses below use `192.168.1.20` as the machine that runs the media apps. Use your own.

- [Addresses and keys](#addresses-and-keys)
- [Gluetun](#gluetun)
- [Push events from Sonarr, Radarr, Lidarr and Prowlarr](#push-events-from-sonarr-radarr-lidarr-and-prowlarr)
- [Proxmox VE](#proxmox-ve)
- [Cloudflare](#cloudflare)
- [Requests, the weekly summary and AI ideas](#requests-the-weekly-summary-and-ai-ideas)
- [Telegram alerts](#telegram-alerts)
- [On the phone's home screen](#on-the-phones-home-screen)
- [Notes per service](#notes-per-service)

## Addresses and keys

| Service | Usual address | What to enter |
|---|---|---|
| Sonarr | `http://192.168.1.20:8989` | API key (Settings → General) |
| Radarr | `http://192.168.1.20:7878` | API key (Settings → General) |
| Lidarr | `http://192.168.1.20:8686` | API key (Settings → General) |
| Readarr | `http://192.168.1.20:8787` | API key (Settings → General) |
| Prowlarr | `http://192.168.1.20:9696` | API key (Settings → General) |
| qBittorrent | `http://192.168.1.20:8080` | Web UI user name and password |
| Transmission | `http://192.168.1.20:9091` | RPC user name and password, if set |
| Deluge | `http://192.168.1.20:8112` | Web UI password. The Web UI must be connected to a daemon. |
| SABnzbd | `http://192.168.1.20:8080` | API key (Config → General) |
| NZBGet | `http://192.168.1.20:6789` | Control user name and password (version 18 or newer) |
| Gluetun | `http://192.168.1.20:8000` | API key that you create, see [Gluetun](#gluetun) |
| Jackett | `http://192.168.1.20:9117` | API key (top of the Jackett page) |
| Autobrr | `http://192.168.1.20:7474` | API key (Settings → API keys) |
| Plex | `http://192.168.1.20:32400` | X-Plex-Token |
| Jellyfin | `http://192.168.1.20:8096` | API key (Dashboard → API Keys) |
| Audiobookshelf | `http://192.168.1.20:13378` | API key (Settings → API Keys; before version 2.26: Settings → Users → your user) |
| Tautulli | `http://192.168.1.20:8181` | API key (Settings → Web Interface) |
| Overseerr, Jellyseerr | `http://192.168.1.20:5055` | API key (Settings → General) |
| Bazarr | `http://192.168.1.20:6767` | API key (Settings → General) |
| Tdarr | `http://192.168.1.20:8265` | Only if Tdarr's own login is on |
| Immich | `http://192.168.1.20:2283` | API key of an admin user (needed for the server statistics) |
| Proxmox VE | `https://192.168.1.5:8006` | API token, see [Proxmox VE](#proxmox-ve). Tick "Accept self-signed certificate". |
| Portainer | `https://192.168.1.20:9443` | Access token (My account → Access tokens). Tick "Accept self-signed certificate". |
| TrueNAS | `https://192.168.1.30` | API key. Uses the REST API, which TrueNAS removes from version 25.04 on. |
| Glances | `http://192.168.1.20:61208` | Only if Glances' own login is on |
| Uptime Kuma | `http://192.168.1.20:3001` | API key (Settings → API Keys). ControlARR reads `/metrics`. |
| Pi-hole (version 6) | `http://192.168.1.2` | App password (Settings → Web interface / API) |
| AdGuard Home | `http://192.168.1.2:3000` | Admin user name and password |
| Cloudflare | `https://api.cloudflare.com/client/v4` | Read-only token and account ID, see [Cloudflare](#cloudflare) |

A ControlARR helper for [container control](../README.md#container-control) is not added here
but paired under Settings → Container control.

**Test** reports the version and the response time, or says what is wrong. **Find** scans the
guests of a connected Proxmox host, or a /24 network you type in, for these apps on their usual
ports; it sends no credentials. **Dashy** reads a Dashy `conf.yml` and pre-fills the services it
recognises. With both you review each service and enter its key before saving.

ControlARR has to be able to reach each address from where it runs. From inside a Docker
container, `localhost` is the container itself: use the machine's network address instead.

## Gluetun

The VPN page uses Gluetun's control server, which listens on port 8000 inside the container.
Two things are needed: an API key with permission for a handful of routes, and the port being
reachable from ControlARR.

> Publishing the port means re-creating the Gluetun container. If qBittorrent uses Gluetun's
> network (`network_mode: service:gluetun`), it has to be re-created afterwards as well. Step 4
> does both.

1. Make up a key:

   ```bash
   openssl rand -hex 24
   ```

2. Create Gluetun's authentication file. Gluetun reads `/gluetun/auth/config.toml`, so if your
   Compose file mounts a folder at `/gluetun`, the file goes in `auth/config.toml` inside that
   folder. ControlARR needs only these routes:

   ```toml
   [[roles]]
   name = "controlarr"
   routes = [
     "GET /v1/vpn/status", "PUT /v1/vpn/status",
     "GET /v1/openvpn/status", "PUT /v1/openvpn/status",
     "GET /v1/publicip/ip",
     "GET /v1/portforward", "GET /v1/openvpn/portforwarded",
   ]
   auth = "apikey"
   apikey = "PASTE_THE_KEY_HERE"
   ```

   If nothing is mounted at `/gluetun`, mount the file itself:
   `- ./gluetun-auth/config.toml:/gluetun/auth/config.toml:ro`

3. Publish the control server in the `gluetun` service of your Compose file:

   ```yaml
       ports:
         - 8000:8000
   ```

   Port 8000 is then open to your network, protected by the key.

4. Re-create Gluetun, wait until it is healthy, then re-create qBittorrent:

   ```bash
   docker compose up -d gluetun
   docker inspect -f '{{.State.Health.Status}}' gluetun      # repeat until it says "healthy"
   docker compose up -d --force-recreate qbittorrent
   ```

   To check that qBittorrent is attached and leaves through the VPN:

   ```bash
   docker exec gluetun wget -qO- https://api.ipify.org; echo
   docker exec qbittorrent wget -qO- https://api.ipify.org; echo     # must print the same address
   ```

5. Add Gluetun in ControlARR with the key. If you have exactly one qBittorrent it is linked to
   Gluetun automatically; otherwise choose it in the Gluetun entry.

**Reconnect VPN** in ControlARR restarts the VPN process inside Gluetun through the control
server. The container is neither restarted nor re-created, so qBittorrent stays attached.
ControlARR has no "update Gluetun" action, on purpose.

Two things that are worth knowing when running Gluetun, unrelated to ControlARR:

- A container watchdog such as autoheal can make things worse. If it restarts Gluetun whenever a
  VPN connection takes longer than the health check allows, every restart logs in to the VPN
  provider again, and providers answer many logins in a row with a temporary block. Exclude
  Gluetun from the watchdog (for autoheal: the label `autoheal=False`) and let Gluetun's own
  `HEALTH_RESTART_VPN` recover the tunnel.
- Automatic image updates re-create Gluetun and detach qBittorrent. Either keep Gluetun out of
  the updater or use container control's re-attach action afterwards.

## Push events from Sonarr, Radarr, Lidarr and Prowlarr

Settings → the service → **Push events → Enable**. Do this while you have ControlARR open at
the address the other apps can reach it at, not as `localhost`.

ControlARR creates a webhook connection named "ControlARR" in that app. Grabs, imports,
upgrades, failed downloads, manual-import requests, health issues and app updates then arrive
at once instead of at the next poll. Enabling it again updates the same connection.

The webhook address contains a random token, which is what authenticates it; webhooks do not
use the password login.

## Proxmox VE

1. In Proxmox: Datacenter → Permissions → **API Tokens** → Add. Choose a user and the token ID
   `controlarr`.
2. Leave **Privilege Separation** ticked and give the token its own permission: Datacenter →
   Permissions → Add → **API Token Permission**, path `/`, role **PVEAuditor**. That is
   read-only access to the host, guests, storage, disks, backups and tasks.
3. Optional, for start, shutdown and reboot from ControlARR: also give the token a role that
   contains **VM.PowerMgmt** on `/vms`.
4. In ControlARR enter the token as `user@realm!controlarr=<secret>`.
5. Under **Protected guests**, list the IDs of guests that ControlARR must never offer to stop.
   The guest that runs ControlARR itself is protected automatically.

## Cloudflare

Read-only. ControlARR lists the public host names on your Cloudflare tunnels and marks admin
pages that have no Access policy in front of them. It changes nothing in Cloudflare.

1. Cloudflare dashboard → My Profile → API Tokens → Create Token → Custom, with:
   - Account → **Cloudflare Tunnel → Read**
   - Account → **Access: Apps and Policies → Read**
2. Copy the **account ID** from the overview page of any of your domains.
3. Add the service with the address `https://api.cloudflare.com/client/v4`, the token and the
   account ID.

## Requests, the weekly summary and AI ideas

- **Overseerr and Jellyseerr:** Requests → **Enable push events** adds a webhook, so pending,
  approved and available requests appear in the activity feed, and on Telegram if you turn on
  the "Media requests" rule.
- **Weekly summary:** Advisor → **Weekly digest**. Choose the day and time; **Send now** tests
  it. Needs Telegram.
- **AI ideas** (optional, off by default): Advisor → **AI ideas**. Paste an Anthropic API key,
  which is stored encrypted and not shown again. **Preview what will be sent** shows the exact
  text: service types, versions, counts and the titles of the Advisor's rules. No addresses,
  host names, user names or media titles. Nothing is sent until you press **Send to Claude**.

## Telegram alerts

Browsers only allow push notifications on HTTPS sites, so on a plain home-network setup alerts
go to Telegram. Under Settings → Notifications:

1. Paste the token of a Telegram bot (create one with @BotFather).
2. Paste the chat ID of the chat or group the bot should write to.
3. Turn alerts on and press **Send test message**.

On by default: VPN down or recovered, qBittorrent detached, IP leak, service unreachable or
recovered, download failed, manual import needed, health issues reported by the *arr apps.
Off by default: torrent finished, imported or upgraded, release grabbed, app updated, media
requests. Each can be changed under **Rules**.

The machine that runs ControlARR needs outgoing HTTPS to `api.telegram.org`.

## On the phone's home screen

Without the Android app, the web app can still be put on the home screen:

- **Android (Chrome):** menu → **Add to Home screen**.
- **iPhone (Safari):** Share → **Add to Home Screen**.

## Notes per service

| Service | Note |
|---|---|
| qBittorrent | Repeated failed logins make qBittorrent ban the address for a while. If its "Host header validation" is on, add the address ControlARR uses to its allowed list. |
| Gluetun | "Unauthorised" means the key does not match the role in `config.toml`, or the file is not mounted where Gluetun looks for it. |
| Plex | Stopping a stream remotely needs Plex Pass. With Tautulli connected, ControlARR stops streams through Tautulli when Plex refuses. |
| Deluge | "Not connected": open the Deluge Web UI once and connect it to your daemon. |
| AdGuard Home | The timed pause needs version 0.107.25 or newer. |
| TrueNAS | Versions that have removed the REST API cannot be read yet. |
| Proxmox VE | No start or stop buttons: the token has no VM.PowerMgmt permission, or the guest is protected. |
| Sonarr | Looking titles up by IMDb or TMDB ID depends on the Sonarr version; if nothing is found, search by name. |
