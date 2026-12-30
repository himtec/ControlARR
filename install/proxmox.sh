#!/usr/bin/env bash
# ControlARR on Proxmox VE: creates a small unprivileged container (LXC) and installs
# ControlARR in it. Run on the Proxmox host as root.
#
#   bash proxmox.sh                  create a container and install ControlARR (asks first)
#   bash proxmox.sh update CTID      update ControlARR in that container
#                                    (options: --version X.Y.Z, --tarball FILE, --image-archive FILE)
#
# It asks whether to install with or without Docker (default: without), works out the
# network, the storage and the next free container ID, shows everything it is about to do,
# and creates nothing until you confirm. It changes no other container and no host setting.
#
# Options (each one skips the matching question):
#   --no-docker | --docker     how ControlARR runs inside the container
#   --ctid N                   container ID
#   --hostname NAME            container name (default: controlarr)
#   --ip dhcp|ADDRESS/PREFIX   network address (default: dhcp)
#   --gateway ADDRESS          gateway, with a fixed address
#   --bridge NAME              network bridge
#   --storage NAME             storage for the container's disk
#   --disk GB  --memory MB     size (defaults: 4 GB / 512 MB without Docker, 8 GB / 1024 MB with)
#   --networks LIST            networks that may open ControlARR, e.g. 192.168.1.0/24
#   --password-file FILE       read the login password from a file instead of asking
#   --version X.Y.Z            release to install (default: latest)
#   --tarball FILE             without Docker: install from a release file on this host
#   --image-archive FILE       with Docker: load the image from a "docker save" file on this host
#   --yes                      do not ask; use the defaults and the options given
#   --dry-run                  show what would be done and stop
set -euo pipefail

RELEASE_URL=${CONTROLARR_RELEASE_URL:-https://github.com/himtec/ControlARR/releases}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

say() { printf '%s\n' "$*"; }
step() { printf '==> %s\n' "$*"; }
warn() { printf 'Warning: %s\n' "$*" >&2; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

# Stops unless FILE matches the checksum in FILE.sha256 (warns when that file is missing).
verify_tarball() { # verify_tarball FILE
  if [[ -f $1.sha256 ]]; then
    [[ $(awk '{print $1; exit}' "$1.sha256") == "$(sha256sum "$1" | awk '{print $1}')" ]] || die "$1 does not match its checksum. Nothing was changed."
  else
    warn "$1.sha256 is not there, so the file could not be checked against its checksum."
  fi
}

case ${1:-} in -h | --help) sed -n '2,28p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;; esac
command -v pct >/dev/null 2>&1 || die "Run this on the Proxmox VE host (pct was not found)."
[[ $EUID -eq 0 ]] || die "Run this as root."

# ---------------------------------------------------------------- update

if [[ ${1:-} == update ]]; then
  ctid=${2:-}
  [[ $ctid =~ ^[0-9]+$ ]] || die "Usage: bash proxmox.sh update CTID [--version X.Y.Z | --tarball FILE [--force] | --image-archive FILE]"
  shift 2
  pct status "$ctid" 2>/dev/null | grep -q running || die "Container $ctid is not running."
  pct exec "$ctid" -- test -x /usr/local/bin/controlarr || die "Container $ctid does not hold a ControlARR install made by this script."
  native=0
  pct exec "$ctid" -- test -d /opt/controlarr/releases && native=1
  args=()
  while [[ $# -gt 0 ]]; do
    case $1 in --tarball | --image-archive | --version) [[ $# -ge 2 ]] || die "$1 needs a value." ;; esac
    case $1 in
      --tarball)
        [[ $native == 1 ]] || die "--tarball is for an install without Docker. With Docker use --image-archive and --version."
        [[ -f $2 ]] || die "No such file: $2"
        verify_tarball "$2"
        pct push "$ctid" "$2" /root/controlarr-update.tar.gz
        if [[ -f $2.sha256 ]]; then pct push "$ctid" "$2.sha256" /root/controlarr-update.tar.gz.sha256; fi
        args+=(--tarball /root/controlarr-update.tar.gz)
        shift
        ;;
      --image-archive)
        [[ $native == 0 ]] || die "--image-archive is for an install with Docker. Without Docker use --tarball."
        [[ -f $2 ]] || die "No such file: $2"
        pct push "$ctid" "$2" /root/controlarr-image.tar
        pct exec "$ctid" -- sh -c 'docker load -q -i /root/controlarr-image.tar >/dev/null && rm -f /root/controlarr-image.tar'
        shift
        ;;
      --version)
        # Without Docker the version is an option; with Docker it is the image tag.
        if [[ $native == 1 ]]; then args+=(--version "$2"); else args+=("$2"); fi
        shift
        ;;
      --force)
        [[ $native == 1 ]] || die "--force is for an install without Docker."
        args+=(--force)
        ;;
      *) die "Unknown option: $1" ;;
    esac
    shift
  done
  rc=0
  pct exec "$ctid" -- env LC_ALL=C LANG=C /usr/local/bin/controlarr update "${args[@]}" || rc=$?
  pct exec "$ctid" -- rm -f /root/controlarr-update.tar.gz /root/controlarr-update.tar.gz.sha256
  exit $rc
fi

# ---------------------------------------------------------------- options

MODE="" CTID="" HOSTNAME_="" IPCIDR="" GW="" BRIDGE="" STORAGE="" DISK="" MEM="" NETS="" NETS_SET=0
PASSWORD_FILE="" VERSION="" TARBALL="" IMAGE_ARCHIVE="" YES=0 DRY=0
while [[ $# -gt 0 ]]; do
  case $1 in --ctid | --hostname | --ip | --gateway | --bridge | --storage | --disk | --memory | --networks | --password-file | --version | --tarball | --image-archive) [[ $# -ge 2 ]] || die "$1 needs a value (see --help)." ;; esac
  case $1 in
    --no-docker) MODE=native ;;
    --docker) MODE=docker ;;
    --ctid) CTID=$2; shift ;;
    --hostname) HOSTNAME_=$2; shift ;;
    --ip) IPCIDR=$2; shift ;;
    --gateway) GW=$2; shift ;;
    --bridge) BRIDGE=$2; shift ;;
    --storage) STORAGE=$2; shift ;;
    --disk) DISK=$2; shift ;;
    --memory) MEM=$2; shift ;;
    --networks) NETS=$2; NETS_SET=1; shift ;;
    --password-file) PASSWORD_FILE=$2; shift ;;
    --version) VERSION=${2#v}; shift ;;
    --tarball) TARBALL=$2; shift ;;
    --image-archive) IMAGE_ARCHIVE=$2; shift ;;
    --yes | -y) YES=1 ;;
    --dry-run) DRY=1 ;;
    *) die "Unknown option: $1 (see --help)" ;;
  esac
  shift
done
[[ -z $TARBALL || -f $TARBALL ]] || die "No such file: $TARBALL"
[[ -z $TARBALL ]] || verify_tarball "$TARBALL"
[[ -z $IMAGE_ARCHIVE || -f $IMAGE_ARCHIVE ]] || die "No such file: $IMAGE_ARCHIVE"
[[ -z $PASSWORD_FILE || -f $PASSWORD_FILE ]] || die "No such file: $PASSWORD_FILE"

ask() { # ask VAR "Question" "default"; keeps a value given as an option
  local reply=""
  if [[ -n ${!1} ]]; then return; fi
  if [[ $YES == 1 ]]; then printf -v "$1" '%s' "$3"; return; fi
  read -r -p "$2 [$3]: " reply || true
  printf -v "$1" '%s' "${reply:-$3}"
}

# ---------------------------------------------------------------- what this host has

default_bridge() {
  local dev
  dev=$(ip -4 route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") {print $(i + 1); exit}}')
  if [[ -n $dev && -d /sys/class/net/$dev/bridge ]]; then echo "$dev"; return; fi
  local b
  for b in /sys/class/net/vmbr*; do
    [[ -e $b ]] && { basename "$b"; return; }
  done
  echo vmbr0
}
bridge_network() { ip -4 route show dev "$1" scope link 2>/dev/null | awk '$1 ~ /\// {print $1; exit}'; }
default_gateway() { ip -4 route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "via") {print $(i + 1); exit}}'; }
storage_for() { pvesm status --content "$1" 2>/dev/null | awk 'NR > 1 && $3 == "active" {print $1; exit}'; }

# ---------------------------------------------------------------- questions

say "ControlARR installer for Proxmox VE"
say
if [[ -z $MODE ]]; then
  if [[ $YES == 1 ]]; then MODE=native
  else
    say "How should ControlARR run inside the new container?"
    say "  1) Without Docker: a systemd service. Smallest, and the usual choice."
    say "  2) With Docker: the published image with Docker Compose."
    reply=""
    read -r -p "Choice [1]: " reply || true
    case ${reply:-1} in
      1) MODE=native ;;
      2) MODE=docker ;;
      *) die "Please answer 1 or 2." ;;
    esac
  fi
fi

ask CTID "Container ID" "$(pvesh get /cluster/nextid 2>/dev/null || echo 100)"
[[ $CTID =~ ^[0-9]+$ ]] || die "The container ID must be a number."
if pct status "$CTID" >/dev/null 2>&1 || qm status "$CTID" >/dev/null 2>&1; then die "ID $CTID is already in use."; fi
ask HOSTNAME_ "Name of the container" "controlarr"
[[ $HOSTNAME_ =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$ ]] || die "The container name may only contain letters, digits and dashes."
ask BRIDGE "Network bridge" "$(default_bridge)"
[[ -d /sys/class/net/$BRIDGE ]] || die "There is no network bridge named $BRIDGE on this host."
LAN=$(bridge_network "$BRIDGE")
ask IPCIDR "IPv4 address with prefix, e.g. 192.168.1.50/24, or dhcp" "dhcp"
if [[ $IPCIDR != dhcp ]]; then
  [[ $IPCIDR =~ ^[0-9.]+/[0-9]+$ ]] || die "Write the address with its prefix, for example 192.168.1.50/24."
  ask GW "Gateway" "$(default_gateway)"
fi
ask STORAGE "Storage for the container's disk" "$(storage_for rootdir)"
[[ -n $STORAGE ]] || die "No storage that can hold container disks was found. Name one with --storage."
if [[ $MODE == docker ]]; then ask DISK "Disk size in GB" 8; ask MEM "Memory in MB" 1024
else ask DISK "Disk size in GB" 4; ask MEM "Memory in MB" 512
fi
if [[ $NETS_SET == 0 ]]; then
  if [[ $YES == 1 ]]; then NETS=$LAN
  else
    say "Which networks may open ControlARR? Comma separated. Type \"any\" to allow every private address range."
    [[ -n $LAN ]] && say "This host's network on $BRIDGE is $LAN."
    reply=""
    read -r -p "Allowed networks [${LAN:-any}]: " reply || true
    NETS=${reply:-$LAN}
  fi
fi
NETS=${NETS//[[:space:]]/}
[[ ${NETS,,} == any ]] && NETS=""
[[ $NETS =~ ^[0-9A-Fa-f:./,]*$ ]] || die "Allowed networks must look like 192.168.1.0/24,10.0.0.0/8, not \"$NETS\"."
[[ $DISK =~ ^[0-9]+$ && $MEM =~ ^[0-9]+$ ]] || die "Disk size and memory must be whole numbers."
[[ -z $VERSION || $VERSION =~ ^[0-9A-Za-z][0-9A-Za-z.+-]*$ ]] || die "That is not a version number: $VERSION"

PWFILE=""
CREATED=0
FINISHED=0
cleanup() {
  [[ -n $PWFILE ]] && rm -f "$PWFILE"
  if [[ $CREATED == 1 && $FINISHED == 0 ]]; then
    # The password must not stay behind in a half-finished container.
    pct exec "$CTID" -- rm -f /root/.controlarr-password >/dev/null 2>&1 || true
    warn "the install did not finish. Container $CTID was created and is left as it is, so you can look at what went wrong."
    say "  Look inside: pct enter $CTID" >&2
    say "  Remove it:   pct stop $CTID; pct destroy $CTID --purge" >&2
  fi
  return 0
}
trap cleanup EXIT
if [[ -z $PASSWORD_FILE && $YES == 0 && $DRY == 0 ]]; then
  say "Choose the password for signing in to ControlARR (at least 8 characters)."
  while :; do
    read -r -s -p "Password: " p1 || die "No terminal to ask for the password. Use --password-file, or --yes to set it later."
    echo
    if [[ ${#p1} -lt 8 ]]; then say "Too short."; continue; fi
    read -r -s -p "Repeat it: " p2 || die "No terminal to ask for the password. Use --password-file, or --yes to set it later."
    echo
    [[ $p1 == "$p2" ]] && break
    say "The two entries are different. Try again."
  done
  PWFILE=$(mktemp)
  chmod 600 "$PWFILE"
  printf '%s\n' "$p1" > "$PWFILE"
  unset p1 p2
  PASSWORD_FILE=$PWFILE
fi

# Container template: the newest Debian 13 or 12 already downloaded, else it is downloaded.
TPL_STORAGE=$(storage_for vztmpl)
[[ -n $TPL_STORAGE ]] || die "No storage that can hold container templates was found."
TEMPLATE=$(pveam list "$TPL_STORAGE" 2>/dev/null | awk '/debian-1[23]-standard/ {print $1}' | sort -V | tail -n1 || true)
# Nothing is downloaded, not even the list of templates, before you have confirmed.
TEMPLATE_NEEDED=0
[[ -n $TEMPLATE ]] || TEMPLATE_NEEDED=1

NET="name=eth0,bridge=$BRIDGE,ip=$IPCIDR"
[[ -n $GW ]] && NET="$NET,gw=$GW"
FEATURES="nesting=1"
[[ $MODE == docker ]] && FEATURES="nesting=1,keyctl=1"

# ---------------------------------------------------------------- confirm

say
say "This will be created:"
say "  Container     $CTID \"$HOSTNAME_\", unprivileged, starts at boot"
if [[ $TEMPLATE_NEEDED == 1 ]]; then say "  System        the newest Debian 13 or 12 template (will be downloaded to $TPL_STORAGE)"
else say "  System        $TEMPLATE"
fi
say "  Size          $MEM MB memory, $DISK GB disk on $STORAGE, 1 CPU core"
say "  Network       $BRIDGE, address $IPCIDR${GW:+, gateway $GW}"
say "  Features      $FEATURES"
if [[ $MODE == docker ]]; then
  say "  ControlARR    with Docker, ${IMAGE_ARCHIVE:+image from $IMAGE_ARCHIVE, }version ${VERSION:-latest}, in /opt/controlarr"
else
  say "  ControlARR    without Docker, ${TARBALL:+from $TARBALL, }version ${VERSION:-latest}, as a systemd service"
fi
say "  Allowed from  ${NETS:-every private address range}"
if [[ -n $PASSWORD_FILE ]]; then say "  Password      set during the install"
else say "  Password      not set; run \"controlarr set-password\" in the container afterwards"
fi
say "Nothing else on this host is changed."
if [[ $DRY == 1 ]]; then say; say "Dry run: stopping here."; exit 0; fi
if [[ $YES == 0 ]]; then
  reply=""
  read -r -p "Create it? [y/N] " reply || true
  [[ ${reply,,} == y* ]] || die "Cancelled. Nothing was created."
fi

# ---------------------------------------------------------------- create

if [[ $TEMPLATE_NEEDED == 1 ]]; then
  step "Downloading the container template"
  pveam update >/dev/null 2>&1 || true
  TEMPLATE_DOWNLOAD=$(pveam available --section system 2>/dev/null | awk '/debian-1[23]-standard/ {print $2}' | sort -V | tail -n1)
  [[ -n $TEMPLATE_DOWNLOAD ]] || die "No Debian 12 or 13 container template is available."
  pveam download "$TPL_STORAGE" "$TEMPLATE_DOWNLOAD" >/dev/null
  TEMPLATE="$TPL_STORAGE:vztmpl/$TEMPLATE_DOWNLOAD"
fi
step "Creating container $CTID"
pct create "$CTID" "$TEMPLATE" \
  --hostname "$HOSTNAME_" --cores 1 --memory "$MEM" --swap 256 \
  --rootfs "$STORAGE:$DISK" --net0 "$NET" \
  --unprivileged 1 --features "$FEATURES" --onboot 1 --timezone host \
  --description "ControlARR ($([[ $MODE == docker ]] && echo "with Docker" || echo "without Docker")). Update: bash proxmox.sh update $CTID" >/dev/null
CREATED=1
pct start "$CTID"

# A fixed locale: the container does not have the one this shell may be using.
inside() { pct exec "$CTID" -- env LC_ALL=C LANG=C "$@"; }
step "Waiting for the network inside the container"
online=0
for _ in $(seq 1 45); do
  if inside getent hosts deb.debian.org >/dev/null 2>&1; then online=1; break; fi
  sleep 2
done
[[ $online == 1 ]] || die "Container $CTID has no working network (no address, or no DNS). It was created and left as it is so you can look; remove it with: pct destroy $CTID --purge"

step "Installing basic tools"
inside sh -c 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl ca-certificates >/dev/null'

if [[ -n $PASSWORD_FILE ]]; then pct push "$CTID" "$PASSWORD_FILE" /root/.controlarr-password --perms 600; fi

if [[ $MODE == native ]]; then
  opts=(server --yes --networks "$NETS" --hosts "$HOSTNAME_")
  [[ -n $PASSWORD_FILE ]] && opts+=(--password-file /root/.controlarr-password)
  [[ -n $VERSION ]] && opts+=(--version "$VERSION")
  if [[ -n $TARBALL ]]; then
    pct push "$CTID" "$TARBALL" /root/controlarr.tar.gz
    [[ -f $TARBALL.sha256 ]] && pct push "$CTID" "$TARBALL.sha256" /root/controlarr.tar.gz.sha256
    inside sh -c 'mkdir -p /root/controlarr-release && tar -xzf /root/controlarr.tar.gz -C /root/controlarr-release'
    step "Installing ControlARR"
    inside bash /root/controlarr-release/controlarr/install.sh "${opts[@]}" --tarball /root/controlarr.tar.gz
    inside rm -rf /root/controlarr-release /root/controlarr.tar.gz /root/controlarr.tar.gz.sha256
  else
    if [[ -n $VERSION ]]; then base="$RELEASE_URL/download/v$VERSION"; else base="$RELEASE_URL/latest/download"; fi
    step "Installing ControlARR"
    inside sh -c "curl -fsSL -o /root/install.sh '$base/install.sh'"
    inside bash /root/install.sh "${opts[@]}"
    inside rm -f /root/install.sh
  fi
else
  step "Installing Docker"
  # Downloaded first and run second, so a failed download cannot pass for a finished install.
  inside sh -c 'curl -fsSL -o /root/get-docker.sh https://get.docker.com && sh /root/get-docker.sh >/dev/null 2>&1; rc=$?; rm -f /root/get-docker.sh; exit $rc' || die "Docker could not be installed in container $CTID."
  inside docker compose version >/dev/null 2>&1 || die "Docker was installed in container $CTID, but its Compose plugin does not work."
  inside mkdir -p /opt/controlarr
  # The two files are next to this script when it came from a release download, and in
  # ../docker in a copy of the source. Otherwise they are downloaded.
  files=""
  for d in "$HERE" "$HERE/../docker"; do
    if [[ -f $d/compose.yml && -f $d/manage.sh ]]; then files=$d; break; fi
  done
  if [[ -n $files ]]; then
    pct push "$CTID" "$files/compose.yml" /opt/controlarr/compose.yml
    pct push "$CTID" "$files/manage.sh" /opt/controlarr/manage.sh --perms 755
  else
    if [[ -n $VERSION ]]; then base="$RELEASE_URL/download/v$VERSION"; else base="$RELEASE_URL/latest/download"; fi
    inside sh -c "curl -fsSL -o /opt/controlarr/compose.yml '$base/compose.yml' && curl -fsSL -o /opt/controlarr/manage.sh '$base/manage.sh' && chmod 755 /opt/controlarr/manage.sh"
  fi
  if [[ -n $IMAGE_ARCHIVE ]]; then
    step "Loading the image"
    pct push "$CTID" "$IMAGE_ARCHIVE" /root/controlarr-image.tar
    inside sh -c 'docker load -q -i /root/controlarr-image.tar >/dev/null && rm -f /root/controlarr-image.tar'
  fi
  inside sh -c "printf 'CONTROLARR_VERSION=%s\nCONTROLARR_ALLOWED_NETWORKS=%s\nCONTROLARR_ALLOWED_HOSTS=%s\nTZ=%s\n' '${VERSION:-latest}' '$NETS' '$HOSTNAME_' \"\$(readlink /etc/localtime 2>/dev/null | sed -n 's|.*/zoneinfo/||p' | grep . || echo UTC)\" > /opt/controlarr/.env && chmod 600 /opt/controlarr/.env"
  inside ln -sfn /opt/controlarr/manage.sh /usr/local/bin/controlarr
  step "Starting ControlARR"
  if ! out=$(inside sh -c 'cd /opt/controlarr && docker compose up -d 2>&1'); then
    printf '%s\n' "$out" | tail -n 15 >&2
    die "Docker could not start ControlARR. Its last lines are above."
  fi
  started=0
  for _ in $(seq 1 60); do
    if [[ $(inside docker inspect --format '{{.State.Health.Status}}' controlarr 2>/dev/null) == healthy ]]; then started=1; break; fi
    sleep 2
  done
  [[ $started == 1 ]] || die "ControlARR did not start in container $CTID. Look at: pct exec $CTID -- /usr/local/bin/controlarr logs"
  if [[ -n $PASSWORD_FILE ]]; then inside sh -c 'docker exec -i controlarr controlarr set-password < /root/.controlarr-password >/dev/null'; fi
fi
inside rm -f /root/.controlarr-password

FINISHED=1
ADDRESS=$(inside hostname -I | awk '{print $1}')
say
say "ControlARR is running in container $CTID."
say "  Open:     http://$ADDRESS:8455"
[[ -n $PASSWORD_FILE ]] || say "  Password: not set yet. Run: pct exec $CTID -- /usr/local/bin/controlarr set-password"
say "  Update:   bash proxmox.sh update $CTID      (or, inside the container: controlarr update)"
say "  Reset the password: pct exec $CTID -- /usr/local/bin/controlarr set-password"
say "  Remove:   pct stop $CTID && pct destroy $CTID --purge"
