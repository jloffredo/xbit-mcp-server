#!/usr/bin/env bash
# purge.sh: delete demo entries unused for VAULT_INACTIVITY_DAYS, from this
# machine (SPEC-exposure X10). Safe to re-run, and quiet enough for cron: it
# prints "purged N inactive entries".
#
# Touches: rows in the demo's TiDB database (deletes expired entries, writes
# one `expired` audit event each), through `docker run` of the image the
# service runs (the tag deploy.sh recorded in deploy/cloudrun/.deployed-tag).
# PURGE_ENV_FILE holds VAULT_DB_URL for the *app* user (the migration user
# has no DELETE), VAULT_DB_TLS=required and VAULT_INACTIVITY_DAYS=3, and must
# be chmod 600. Its contents are never printed.
#
# Usage: deploy/cloudrun/purge.sh [--help]    DRY_RUN=1 prints only.

# shellcheck source=common.sh
source "$(dirname "$0")/common.sh"
[[ "${1:-}" == "--help" ]] && { usage_from_header "$0"; exit 0; }

load_settings
require PURGE_ENV_FILE
check_secret_file "$PURGE_ENV_FILE"
image="$IMAGE_NAME:$(deployed_tag)"

run docker run --rm --env-file "$PURGE_ENV_FILE" "$image" \
  node dist/vault/purge-inactive.js
