#!/usr/bin/env bash
# Day-to-day commands for a ControlARR install that runs with Docker Compose.
# Keep this file next to compose.yml and run it from anywhere:
#
#   ./manage.sh status
#   ./manage.sh logs [LINES]
#   ./manage.sh update [VERSION]     save settings and data, switch to VERSION (default: latest),
#                                    and go back if the new version does not start
#   ./manage.sh backup               save settings and data to ./backups
#   ./manage.sh set-password         set or reset the login password
#   ./manage.sh auth on|off          switch the password login on or off
#   ./manage.sh pair-code            helper mode: show a new one-time pairing code
#   ./manage.sh uninstall [--purge]  stop and remove the containers (--purge: data and images too)
set -euo pipefail

cd "$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
[[ -f compose.yml ]] || { echo "Error: compose.yml is not next to this script." >&2; exit 1; }

KEEP_BACKUPS=5
say() { printf '%s\n' "$*"; }
step() { printf '==> %s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
compose() { docker compose -f compose.yml "$@"; }

command -v docker >/dev/null 2>&1 || die "Docker is not installed."
docker compose version >/dev/null 2>&1 || die "The Docker Compose plugin is not installed."

env_get() { # env_get KEY DEFAULT
  local v=""
  [[ -f .env ]] && v=$(sed -n "s/^$1=//p" .env | tail -n1)
  echo "${v:-$2}"
}

env_set() { # env_set KEY VALUE
  touch .env
  if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi
}

# Which of the two services exist on this machine (running or stopped).
services() {
  local found=""
  docker container inspect controlarr >/dev/null 2>&1 && found="controlarr"
  docker container inspect controlarr-helper >/dev/null 2>&1 && found="${found:+$found }helper"
  echo "${found:-controlarr}"
}
container_of() { [[ $1 == helper ]] && echo controlarr-helper || echo controlarr; }
image_ref() { echo "$(env_get CONTROLARR_IMAGE ghcr.io/himtec/controlarr):${1:-$(env_get CONTROLARR_VERSION latest)}"; }

# The data folders belong to users inside the containers, so archives are made and unpacked
# by a container as well. That works whether or not you are root on the host.
in_image() { # in_image IMAGE SHELL-COMMAND
  docker run --rm --entrypoint sh -v "$PWD:/work" -w /work "$1" -c "$2"
}

make_backup() { # make_backup IMAGE LABEL -> prints the file name
  local file paths="" p
  file="backups/controlarr-$2-$(date +%Y%m%d-%H%M%S).tar.gz"
  for p in data helper-data .env; do [[ -e $p ]] && paths="$paths $p"; done
  [[ -n $paths ]] || die "Nothing to save: there is no data folder here yet."
  in_image "$1" "mkdir -p backups && chmod 700 backups && umask 077 && tar -czpf '$file' $paths && chown -R $(id -u):$(id -g) backups"
  # shellcheck disable=SC2012
  ls -1t backups/controlarr-*.tar.gz 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f
  echo "$file"
}

restore_backup() { # restore_backup IMAGE FILE
  in_image "$1" "rm -rf data helper-data && tar -xzpf '$2'"
}

running_version() { docker exec "$(container_of "$1")" controlarr version 2>/dev/null || echo unknown; }

# Waits until Docker reports every service healthy.
wait_healthy() {
  local s c state i
  for s in $(services); do
    c=$(container_of "$s")
    state=starting
    for i in $(seq 1 60); do
      state=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$c" 2>/dev/null || echo missing)
      [[ $state == healthy ]] && break
      # Gone, or crashing and being restarted over and over: no point in waiting longer.
      [[ $state == exited || $state == dead || $state == missing || $state == restarting ]] && [[ $i -gt 10 ]] && break
      sleep 2
    done
    [[ $state == healthy ]] || return 1
  done
}

cmd_update() {
  local target=${1:-latest} svcs first old_pin old_image old_version new_version backup
  target=${target#v}
  svcs=$(services)
  first=${svcs%% *}
  old_pin=$(env_get CONTROLARR_VERSION "")
  old_image=$(docker inspect --format '{{.Image}}' "$(container_of "$first")" 2>/dev/null) || die "ControlARR is not running here. Start it first: docker compose up -d"
  old_version=$(running_version "$first")

  step "Getting $(image_ref "$target")"
  if ! docker pull -q "$(image_ref "$target")" >/dev/null 2>&1; then
    docker image inspect "$(image_ref "$target")" >/dev/null 2>&1 || die "Could not download $(image_ref "$target"). Nothing was changed."
    say "    could not download it; using the copy already on this machine"
  fi
  if [[ $(docker image inspect --format '{{.Id}}' "$(image_ref "$target")") == "$old_image" && $old_pin == "$target" ]]; then
    say "ControlARR is already on $old_version."
    return 0
  fi

  step "Stopping ControlARR $old_version and saving settings and data"
  # shellcheck disable=SC2086
  compose stop $svcs >/dev/null 2>&1
  backup=$(make_backup "$old_image" "$old_version")
  say "    $backup"
  # Keep a name for the image that works now, so going back does not depend on a download.
  docker tag "$old_image" "$(image_ref previous)"

  step "Starting $(image_ref "$target")"
  env_set CONTROLARR_VERSION "$target"
  local ok=1
  # shellcheck disable=SC2086
  compose up -d $svcs >/dev/null 2>&1 || ok=0
  [[ $ok == 1 ]] && { wait_healthy || ok=0; }
  new_version=$(running_version "$first")
  if [[ $ok == 1 && $target != latest && $new_version != "$target" ]]; then ok=0; fi

  if [[ $ok == 1 ]]; then
    say
    say "Updated ControlARR from $old_version to $new_version."
    return 0
  fi

  say "Warning: the new version did not start. Going back to $old_version." >&2
  # shellcheck disable=SC2086
  compose stop $svcs >/dev/null 2>&1 || true
  restore_backup "$old_image" "$backup"
  # The saved .env is back. If it followed "latest", that name may now mean the broken image.
  if [[ -z $old_pin || $old_pin == latest ]]; then env_set CONTROLARR_VERSION previous; fi
  # shellcheck disable=SC2086
  compose up -d $svcs >/dev/null 2>&1 || true
  if wait_healthy; then
    say
    [[ -z $old_pin || $old_pin == latest ]] && say "Note: .env now says CONTROLARR_VERSION=previous, the image that was running before. Set it back to latest when a fixed release is out."
    die "The update failed and was undone. ControlARR $old_version is running again with the settings it had before."
  fi
  die "The update failed, and $old_version did not start again either. Settings and data from before the update are in $backup. Look at: ./manage.sh logs"
}

cmd_uninstall() {
  local purge=0 yes=0 reply="" image
  for a in "$@"; do
    case $a in
      --purge) purge=1 ;;
      --yes | -y) yes=1 ;;
      *) die "Unknown option: $a" ;;
    esac
  done
  if [[ $yes == 0 ]]; then
    if [[ $purge == 1 ]]; then say "This removes the ControlARR containers, images, data and backups in $PWD."
    else say "This removes the ControlARR containers. The data and backup folders in $PWD are kept."
    fi
    read -r -p "Continue? [y/N] " reply || true
    [[ ${reply,,} == y* ]] || die "Cancelled."
  fi
  image=$(docker inspect --format '{{.Image}}' "$(container_of "$(services | awk '{print $1}')")" 2>/dev/null || true)
  compose --profile helper down --remove-orphans
  if [[ $purge == 1 ]]; then
    # The folders belong to users inside the containers, so a container deletes them. When the
    # containers were already removed, any ControlARR image that is still here will do.
    [[ -n $image ]] || image=$(docker images -q "$(env_get CONTROLARR_IMAGE ghcr.io/himtec/controlarr)" | head -n1)
    [[ -n $image ]] && in_image "$image" "rm -rf data helper-data backups"
    rm -rf data helper-data backups 2>/dev/null || true
    docker images --format '{{.Repository}}:{{.Tag}}' "$(env_get CONTROLARR_IMAGE ghcr.io/himtec/controlarr)" | xargs -r docker rmi >/dev/null 2>&1 || true
    rm -f .env
    local left=""
    for a in data helper-data backups; do [[ -e $a ]] && left="$left $a"; done
    [[ -z $left ]] || die "The containers and images were removed, but these folders could not be deleted:$left. Delete them as root: sudo rm -rf$left"
    say "ControlARR, its data and its images were removed. You can delete this folder."
  else
    say "The containers were removed. Settings, data and backups are still in $PWD."
    say "Start again with: docker compose up -d   (helper: docker compose up -d helper)"
  fi
}

cmd=${1:-help}
[[ $# -gt 0 ]] && shift
case $cmd in
  status)
    for s in $(services); do
      c=$(container_of "$s")
      printf '%-20s %-10s %s\n' "$c" "$(running_version "$s")" "$(docker inspect --format '{{.State.Status}}{{if .State.Health}} ({{.State.Health.Status}}){{end}}' "$c" 2>/dev/null || echo 'not created')"
    done
    ;;
  logs)
    # shellcheck disable=SC2046
    compose logs --no-log-prefix --tail "${1:-100}" $(services)
    ;;
  restart)
    # shellcheck disable=SC2046
    compose restart $(services)
    ;;
  update) cmd_update "$@" ;;
  backup)
    image=$(docker inspect --format '{{.Image}}' "$(container_of "$(services | awk '{print $1}')")" 2>/dev/null) || die "ControlARR is not running here."
    say "Saved to $PWD/$(make_backup "$image" "$(running_version "$(services | awk '{print $1}')")")"
    ;;
  set-password | auth)
    flags=-i
    [[ -t 0 ]] && flags=-it
    docker exec $flags controlarr controlarr "$cmd" "$@"
    ;;
  pair-code) docker exec controlarr-helper controlarr helper pair-code ;;
  unpair) docker exec controlarr-helper controlarr helper unpair ;;
  version) running_version "$(services | awk '{print $1}')" ;;
  uninstall) cmd_uninstall "$@" ;;
  *)
    sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
    [[ $cmd == help || $cmd == --help || $cmd == -h ]] || exit 2
    ;;
esac
