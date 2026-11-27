#!/usr/bin/env bash
# migrate.sh: apply the vault schema to the demo's TiDB database, from this
# machine (SPEC-exposure X9). Safe to re-run: it prints "Vault schema is up to
# date" when there's nothing to do.
#
# Touches: the TiDB database named in MIGRATE_ENV_FILE (schema only), through
# `docker run` of the image tagged with the current commit (build-push.sh
# builds it). MIGRATE_ENV_FILE holds VAULT_DB_URL for the migration user and
# VAULT_DB_TLS=required, and must be chmod 600. Its contents are never printed.
#
# Usage: deploy/cloudrun/migrate.sh [--help]    DRY_RUN=1 prints only.

# shellcheck source=common.sh
source "$(dirname "$0")/common.sh"
[[ "${1:-}" == "--help" ]] && { usage_from_header "$0"; exit 0; }

load_settings
require MIGRATE_ENV_FILE
check_secret_file "$MIGRATE_ENV_FILE"
image="$IMAGE_NAME:$(image_tag)"

say "Migrating with $image"
run docker run --rm --env-file "$MIGRATE_ENV_FILE" "$image" \
  node dist/vault/migrate.js
