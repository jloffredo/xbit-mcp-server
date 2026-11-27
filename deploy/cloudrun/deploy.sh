#!/usr/bin/env bash
# deploy.sh: create or update the Cloud Run service with the image of the
# current commit (SPEC-exposure X2, X3, X5, X8, X10, X15). Safe to re-run.
#
# Touches, in project PROJECT_ID:
#   - service account <SERVICE>-run, which may read the two secrets and
#     nothing else;
#   - IAM on secrets SECRET_MASTER_KEYS and SECRET_DB_URL (read access for
#     that account). The secrets and their values must already exist; this
#     script never sees the values;
#   - Cloud Run service SERVICE in REGION: public, request-based billing,
#     0-1 instances, 1 vCPU, 512 MiB, concurrency 20, 60 s timeout;
#   - local files deploy/cloudrun/.deployed-tag (for purge.sh) and
#     deploy/cloudrun/.public-url (the demo's origin), both gitignored.
# The image must already be in Artifact Registry (build-push.sh), and the
# schema current (migrate.sh): the server refuses to start otherwise.
#
# Usage: deploy/cloudrun/deploy.sh [--help]    DRY_RUN=1 prints only.

# shellcheck source=common.sh
source "$(dirname "$0")/common.sh"
[[ "${1:-}" == "--help" ]] && { usage_from_header "$0"; exit 0; }

load_settings
require DCM_BASE_URL HTTP_TRUST_PROXY SECRET_MASTER_KEYS SECRET_DB_URL
tag="$(image_tag)"
image="$IMAGE_NAME:$tag"
account="$SERVICE-run@$PROJECT_ID.iam.gserviceaccount.com"

say "Checking the image and the secrets"
if ! query gcloud artifacts docker images describe "$image" >/dev/null 2>&1; then
  [[ "$DRY_RUN" == "1" ]] || die "$image is not in Artifact Registry; run build-push.sh"
fi
for secret in "$SECRET_MASTER_KEYS" "$SECRET_DB_URL"; do
  state="$(query gcloud secrets versions describe latest --secret="$secret" \
    --project="$PROJECT_ID" --format='value(state)' 2>/dev/null || true)"
  if [[ "$state" != "ENABLED" && "$DRY_RUN" != "1" ]]; then
    die "secret $secret has no enabled version (README: Demo deployment, step 4)"
  fi
done

say "Service account $account"
if query gcloud iam service-accounts describe "$account" \
  --project="$PROJECT_ID" >/dev/null 2>&1; then
  echo "exists"
else
  run gcloud iam service-accounts create "$SERVICE-run" --project="$PROJECT_ID" \
    --display-name="xBit MCP demo (Cloud Run)"
fi
for secret in "$SECRET_MASTER_KEYS" "$SECRET_DB_URL"; do
  run gcloud secrets add-iam-policy-binding "$secret" --project="$PROJECT_ID" \
    --member="serviceAccount:$account" \
    --role=roles/secretmanager.secretAccessor --condition=None --quiet
done

# The deterministic URL (https://<service>-<project number>.<region>.run.app).
# The server answers only its PUBLIC_BASE_URL host (H7), so this is the URL to
# share; Cloud Run's other, hash-based URL gets 403.
if number="$(query gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"; then
  public_url="https://$SERVICE-$number.$REGION.run.app"
else
  public_url="https://$SERVICE-PROJECT_NUMBER.$REGION.run.app"
fi

yaml_quote() {
  local v="${1//\'/\'\'}"
  printf "'%s'" "$v"
}
env_file="$(mktemp)"
trap 'rm -f "$env_file"' EXIT
{
  echo "PUBLIC_BASE_URL: $(yaml_quote "$public_url")"
  echo "HTTP_HOST: '0.0.0.0'"
  echo "HTTP_PORT: '8080'"
  echo "HTTP_TRUST_PROXY: $(yaml_quote "$HTTP_TRUST_PROXY")"
  echo "DCM_BASE_URL: $(yaml_quote "$DCM_BASE_URL")"
  echo "VAULT_DB_TLS: 'required'"
  echo "VAULT_DB_POOL_SIZE: '5'"
  echo "VAULT_INACTIVITY_DAYS: '3'"
  echo "PORTAL_NOTICE: 'sandbox-demo'"
} >"$env_file"
say "Environment (no secrets in it):"
sed 's/^/    /' "$env_file"

say "Deploying $SERVICE with $image"
run gcloud run deploy "$SERVICE" --project="$PROJECT_ID" --region="$REGION" \
  --image="$image" \
  --service-account="$account" \
  --allow-unauthenticated --ingress=all \
  --port=8080 --cpu=1 --memory=512Mi --concurrency=20 --timeout=60 \
  --min-instances=0 --max-instances=1 \
  --cpu-throttling --no-cpu-boost \
  --env-vars-file="$env_file" \
  --set-secrets="VAULT_MASTER_KEYS=$SECRET_MASTER_KEYS:latest,VAULT_DB_URL=$SECRET_DB_URL:latest"

if [[ "$DRY_RUN" != "1" ]]; then
  printf '%s\n' "$tag" >"$DEPLOYED_TAG_FILE"
  printf '%s\n' "$public_url" >"$CLOUDRUN_DIR/.public-url"
fi
say "Done. The demo's address is in deploy/cloudrun/.public-url"
