#!/usr/bin/env bash
# teardown.sh: delete the demo from Google Cloud. Asks for --yes.
#
# Deletes, in project PROJECT_ID:
#   - Cloud Run service SERVICE (REGION);
#   - service account <SERVICE>-run;
#   - secrets SECRET_MASTER_KEYS and SECRET_DB_URL, with every version. Keep
#     your own copy of the master key if you'll redeploy against the same
#     TiDB data: without it, the stored keys can't be decrypted;
#   - Artifact Registry repository REPOSITORY, with every image;
#   - local files deploy/cloudrun/.deployed-tag and .public-url.
# Leaves alone: the budget, the spend cap, the log exclusion (all free), the
# TiDB instance and its data, and the local migrate/purge env files.
#
# Usage: deploy/cloudrun/teardown.sh --yes | --help    DRY_RUN=1 prints only.

# shellcheck source=common.sh
source "$(dirname "$0")/common.sh"
[[ "${1:-}" == "--help" ]] && { usage_from_header "$0"; exit 0; }
[[ "${1:-}" == "--yes" ]] || die "this deletes the demo; run it with --yes"

load_settings
account="$SERVICE-run@$PROJECT_ID.iam.gserviceaccount.com"

run gcloud run services delete "$SERVICE" --project="$PROJECT_ID" \
  --region="$REGION" --quiet || true
run gcloud iam service-accounts delete "$account" --project="$PROJECT_ID" \
  --quiet || true
for secret in "${SECRET_MASTER_KEYS:-}" "${SECRET_DB_URL:-}"; do
  [[ -n "$secret" ]] || continue
  run gcloud secrets delete "$secret" --project="$PROJECT_ID" --quiet || true
done
run gcloud artifacts repositories delete "$REPOSITORY" --project="$PROJECT_ID" \
  --location="$REGION" --quiet || true
run rm -f "$DEPLOYED_TAG_FILE" "$CLOUDRUN_DIR/.public-url"
say "Done. Budget, spend cap, log exclusion and TiDB are untouched."
