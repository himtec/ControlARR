# Changelog

Notable changes in each release. Versions follow [semantic versioning](https://semver.org);
before 1.0, a minor version (0.x) may change behaviour.

## 0.6.0-beta.1

The first public release.

### Added

- **Password login**, on by default, for the browser, the Android app, its widget and its
  background checks. Wrong guesses are slowed down. The password is set and reset on the
  server with `controlarr set-password`. Settings lists the signed-in devices.
- **A closed pass-through.** The browser can only make the calls to a service that the web app
  itself uses. A saved key is only sent to the server it was saved for.
- **Container control as an opt-in feature.** Off by default, and only available while the
  login is on.
- **Pairing.** A helper on another machine is connected with a one-time code instead of a
  token copied by hand.
- **Install without Docker**: `install.sh` sets up a systemd service that runs as a limited
  user, and a `controlarr` command to manage it.
- **Updates that undo themselves.** `controlarr update` and `manage.sh update` save settings and
  data, start the new version, and go back to the previous one if it does not answer.
- **Proxmox installer** that asks whether to install with or without Docker, works out network,
  storage and container ID, and shows everything before creating the container.

### Changed

- The separate "agent" image is gone. The same program now also runs as the **helper**
  (`controlarr helper`), and there is one image and one download for everything. Existing agents
  keep working with their token.
- In the Docker image the web server no longer needs the Docker socket and runs as user 1000.
  The helper is a separate process inside the container.
- `CONTROLARR_SECRET` is optional. Without it a key is created in the data folder.
- The default for `CONTROLARR_ALLOWED_NETWORKS` is every private address range.
- The lists of protected containers (helper and Portainer) start empty instead of containing
  built-in names.
- The time zone for the weekly summary defaults to the system's (`UTC` with Docker Compose unless `TZ` is set).
- Android: cloud backup of the app's data is off, because it now holds a session token.

### Upgrading from an earlier version

A data folder from an earlier version loads unchanged. The login is on afterwards, so set a
password on the server first. See "Backup, restore and moving" in the README.
