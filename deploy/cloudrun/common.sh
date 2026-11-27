# shellcheck shell=bash
# Shared helpers for deploy/cloudrun/*.sh (SPEC-exposure). Sourced, not run.
#
# Rules every script follows:
#   - Settings come from deploy/cloudrun/.env (names only, never secrets).
#   - Every command that changes something goes through `run`, which prints it
#     first. With DRY_RUN=1 it only prints. No secret value is ever an argument,
#     so printing a command is always safe.
#   - Read-only lookups go through `query`; in a dry run they find nothing, so
#     the output shows the full first-run path.

set -euo pipefail

CLOUDRUN_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$CLOUDRUN_DIR/../.." && pwd)"
DRY_RUN="${DRY_RUN:-0}"

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

say() {
  printf '==> %s\n' "$*"
}

# Print a command (shell-quoted), then run it unless DRY_RUN=1.
run() {
  printf '+'
  printf ' %q' "$@"
  printf '\n'
  if [[ "$DRY_RUN" != "1" ]]; then
    "$@"
  fi
}

# A read-only lookup. Prints nothing and fails in a dry run.
query() {
  if [[ "$DRY_RUN" == "1" ]]; then
    return 1
  fi
  "$@"
}

load_settings() {
  local file="$CLOUDRUN_DIR/.env"
  [[ -f "$file" ]] || die "missing $file (copy deploy/cloudrun/env.example)"
  # shellcheck source=/dev/null
  source "$file"
  local name
  for name in PROJECT_ID REGION SERVICE REPOSITORY; do
    [[ -n "${!name:-}" ]] || die "$name is empty in deploy/cloudrun/.env"
  done
  if [[ "$DRY_RUN" != "1" ]]; then
    command -v gcloud >/dev/null || die "gcloud is not installed"
  fi
  # shellcheck disable=SC2034 # used by the scripts that source this file
  REGISTRY="$REGION-docker.pkg.dev"
  # shellcheck disable=SC2034
  IMAGE_NAME="$REGISTRY/$PROJECT_ID/$REPOSITORY/xbit-mcp-server"
}

require() {
  local name
  for name in "$@"; do
    [[ -n "${!name:-}" ]] || die "$name is empty in deploy/cloudrun/.env"
  done
}

# The image tag: the commit being deployed. Refuses uncommitted changes, so a
# tag always names exactly one tree.
image_tag() {
  if [[ -n "$(git -C "$REPO_ROOT" status --porcelain)" ]]; then
    die "the working tree has uncommitted changes; commit first"
  fi
  git -C "$REPO_ROOT" rev-parse --short=12 HEAD
}

# The tag deploy.sh last deployed, so purge.sh (often run from cron) uses the
# image the service runs, whatever is checked out now.
DEPLOYED_TAG_FILE="$CLOUDRUN_DIR/.deployed-tag"

deployed_tag() {
  [[ -f "$DEPLOYED_TAG_FILE" ]] || die "nothing deployed yet (no $DEPLOYED_TAG_FILE)"
  local tag
  tag="$(<"$DEPLOYED_TAG_FILE")"
  [[ "$tag" =~ ^[0-9a-f]{7,40}$ ]] || die "$DEPLOYED_TAG_FILE doesn't hold a commit id"
  printf '%s\n' "$tag"
}

# A local env file holding a DB password: must exist and be readable by its
# owner only (600 or 400).
check_secret_file() {
  local file="$1" perms
  [[ -f "$file" ]] || die "missing $file"
  perms="$(stat -c %a "$file" 2>/dev/null || stat -f %Lp "$file")"
  case "$perms" in
    600 | 400) ;;
    *) die "$file is mode $perms; run: chmod 600 $file" ;;
  esac
}

usage_from_header() {
  # Print the script's leading comment block (after the shebang) as its help.
  sed -n '2,/^[^#]/{/^#/s/^# \{0,1\}//p}' "$1"
}
