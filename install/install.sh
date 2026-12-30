#!/usr/bin/env bash
# ControlARR installer for Linux with systemd, without Docker.
#
#   sudo bash install.sh                 the ControlARR server (web app on port 8455)
#   sudo bash install.sh helper          only the helper, on a machine that runs your Docker containers
#
# Options:
#   --version X.Y.Z        install this release instead of the latest
#   --tarball FILE         install from a release file you already downloaded
#   --port N               port (8455 for the server, 8456 for the helper)
#   --networks LIST        networks that may open the web app, e.g. 192.168.1.0/24
#   --hosts LIST           host names you type in the browser besides the IP address
#   --password-file FILE   read the login password from a file instead of asking
#   --allow-ip ADDRESS     helper: only accept calls from this address
#   --protect NAMES        helper: containers that must never be restarted
#   --yes                  do not ask; use the defaults and the options given
#
# It installs the program in /opt/controlarr, settings in /etc/controlarr and data in
# /var/lib/controlarr, creates a limited user "controlarr" for the server, and starts a
# systemd service. Afterwards the `controlarr` command updates or removes it.
set -euo pipefail

RELEASE_URL=${CONTROLARR_RELEASE_URL:-https://github.com/himtec/ControlARR/releases}

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
has() { command -v "$1" >/dev/null 2>&1; }

usage() {
  cat <<'EOF'
ControlARR installer for Linux with systemd, without Docker.

  sudo bash install.sh                 the ControlARR server (web app on port 8455)
  sudo bash install.sh helper          only the helper, on a machine that runs your Docker containers

Options:
  --version X.Y.Z        install this release instead of the latest
  --tarball FILE         install from a release file you already downloaded
  --port N               port (8455 for the server, 8456 for the helper)
  --networks LIST        networks that may open the web app, e.g. 192.168.1.0/24
  --hosts LIST           host names you type in the browser besides the IP address
  --password-file FILE   read the login password from a file instead of asking
  --allow-ip ADDRESS     helper: only accept calls from this address
  --protect NAMES        helper: containers that must never be restarted
  --yes                  do not ask; use the defaults and the options given

It installs the program in /opt/controlarr, settings in /etc/controlarr and data in
/var/lib/controlarr, creates a limited user "controlarr" for the server, and starts a
systemd service. Afterwards the `controlarr` command updates or removes it.
EOF
}

# Everything runs inside main, called on the last line. That way bash has read the whole
# script before any of it runs, also when it is piped in (curl ... | sudo bash).
main() {

tarball="" version="" yes=0 pass=()
while [[ $# -gt 0 ]]; do
  case $1 in --tarball | --version | --port | --networks | --hosts | --password-file | --allow-ip | --protect) [[ $# -ge 2 ]] || die "$1 needs a value (see --help)." ;; esac
  case $1 in
    --tarball) tarball=$2; shift ;;
    --version) version=$2; shift ;;
    --yes | -y) yes=1; pass+=("$1") ;;
    --port | --networks | --hosts | --password-file | --allow-ip | --protect) pass+=("$1" "$2"); shift ;;
    server | helper) pass+=("$1") ;;
    -h | --help) usage; exit 0 ;;
    *) die "Unknown option: $1 (see --help)" ;;
  esac
  shift
done

[[ $EUID -eq 0 ]] || die "Run this as root (sudo bash install.sh)."
[[ -d /run/systemd/system ]] || die "This installer needs systemd. On other systems use the Docker image."

# Piped from curl: the questions must still come from the keyboard.
if [[ $yes == 0 && ! -t 0 ]]; then
  if [[ -r /dev/tty ]]; then exec < /dev/tty; else die "No terminal to ask questions on. Add --yes and the options you need (see --help)."; fi
fi

# Things a minimal system may lack.
missing=()
has tar || missing+=(tar)
has curl || has wget || missing+=(curl)
[[ -e /etc/ssl/certs/ca-certificates.crt || -d /etc/pki/tls/certs ]] || missing+=(ca-certificates)
if [[ ${#missing[@]} -gt 0 ]]; then
  echo "==> Installing: ${missing[*]}"
  if has apt-get; then apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${missing[@]}" >/dev/null
  elif has dnf; then dnf install -y -q "${missing[@]}"
  elif has pacman; then pacman -Sy --noconfirm "${missing[@]}" >/dev/null
  elif has zypper; then zypper -q install -y "${missing[@]}"
  else die "Please install these first: ${missing[*]}"
  fi
fi

here=$(cd "$(dirname "${BASH_SOURCE[0]:-.}")" && pwd)
if [[ -z $tarball && -z $version && -f $here/controlarr.mjs && -x $here/bin/controlarr ]]; then
  # Run from inside an unpacked release.
  exec "$here/bin/controlarr" _install --from "$here" "${pass[@]}"
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fetch() {
  if has curl; then curl -fsSL --retry 3 -o "$2" "$1"; else wget -q -O "$2" "$1"; fi
}
if [[ -z $tarball ]]; then
  if [[ -n $version ]]; then base="$RELEASE_URL/download/v${version#v}"; else base="$RELEASE_URL/latest/download"; fi
  echo "==> Downloading ControlARR ${version:-(latest release)}"
  fetch "$base/controlarr.tar.gz" "$work/controlarr.tar.gz" || die "Download failed: $base/controlarr.tar.gz"
  fetch "$base/controlarr.tar.gz.sha256" "$work/controlarr.tar.gz.sha256" || die "Download failed: $base/controlarr.tar.gz.sha256"
  tarball=$work/controlarr.tar.gz
fi
[[ -f $tarball ]] || die "No such file: $tarball"
if [[ -f $tarball.sha256 ]]; then
  [[ $(awk '{print $1; exit}' "$tarball.sha256") == "$(sha256sum "$tarball" | awk '{print $1}')" ]] || die "The download does not match its checksum."
else
  echo "Warning: $tarball.sha256 is not there, so the file could not be checked against its checksum." >&2
fi
tar -xzf "$tarball" -C "$work"
[[ -x $work/controlarr/bin/controlarr ]] || die "That file is not a ControlARR release."
"$work/controlarr/bin/controlarr" _install --from "$work/controlarr" "${pass[@]}"
}

# One line on purpose: bash must have read "exit" before main switches its input to the terminal.
main "$@"; exit
