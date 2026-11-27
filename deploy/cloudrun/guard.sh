#!/usr/bin/env bash
# guard.sh: the cost and log guards, set up before anything is deployed
# (SPEC-exposure X7, X11, X17). Safe to re-run.
#
# Touches, in project PROJECT_ID:
#   - the Artifact Registry API, Cloud Run API, Secret Manager API and Cloud
#     Billing Budget API (enabled);
#   - the Docker repository REPOSITORY in REGION, with a cleanup policy that
#     keeps the 2 newest images (X17);
#   - the _Default log sink: an exclusion named drop-run-requests that drops
#     Cloud Run's request log, whose entries hold full URLs and so tokens (X7);
#   - billing account BILLING_ACCOUNT: a $1 budget for this project, with all
#     credits subtracted (so it shows what would really be charged), alerting
#     at 1%, 50% and 100% (X11).
# It also prints the console steps for the Cloud Run spend cap ($1 gross per
# month, X11), which it can't verify itself.
#
# Usage: deploy/cloudrun/guard.sh [--help]    DRY_RUN=1 prints only.

# shellcheck source=common.sh
source "$(dirname "$0")/common.sh"
[[ "${1:-}" == "--help" ]] && { usage_from_header "$0"; exit 0; }

load_settings
require BILLING_ACCOUNT

say "Enabling the APIs the demo uses"
run gcloud services enable --project="$PROJECT_ID" \
  artifactregistry.googleapis.com run.googleapis.com \
  secretmanager.googleapis.com billingbudgets.googleapis.com

say "Artifact Registry repository $REPOSITORY ($REGION)"
if query gcloud artifacts repositories describe "$REPOSITORY" \
  --project="$PROJECT_ID" --location="$REGION" >/dev/null 2>&1; then
  echo "exists"
else
  run gcloud artifacts repositories create "$REPOSITORY" \
    --project="$PROJECT_ID" --location="$REGION" \
    --repository-format=docker \
    --description="xBit MCP demo images (SPEC-exposure)"
fi

policy="$(mktemp)"
trap 'rm -f "$policy"' EXIT
cat >"$policy" <<'JSON'
[
  {
    "name": "keep-2-newest",
    "action": { "type": "Keep" },
    "mostRecentVersions": { "keepCount": 2 }
  },
  {
    "name": "delete-the-rest",
    "action": { "type": "Delete" },
    "condition": { "tagState": "any" }
  }
]
JSON
run gcloud artifacts repositories set-cleanup-policies "$REPOSITORY" \
  --project="$PROJECT_ID" --location="$REGION" \
  --policy="$policy" --no-dry-run

say "Log exclusion: drop Cloud Run request logs (they hold full URLs)"
if query gcloud logging sinks describe _Default --project="$PROJECT_ID" \
  --format='value(exclusions[].name)' 2>/dev/null | grep -qw drop-run-requests; then
  echo "exists"
else
  run gcloud logging sinks update _Default --project="$PROJECT_ID" \
    --add-exclusion='name=drop-run-requests,filter=LOG_ID("run.googleapis.com/requests")'
fi

say "Budget: \$1 net (all credits subtracted), alerts at 1%, 50%, 100%"
budget_name="xbit-mcp-demo ($PROJECT_ID)"
if query gcloud billing budgets list --billing-account="$BILLING_ACCOUNT" \
  --format='value(displayName)' 2>/dev/null | grep -qxF "$budget_name"; then
  echo "exists (check its amount and thresholds in the console)"
else
  run gcloud billing budgets create --billing-account="$BILLING_ACCOUNT" \
    --display-name="$budget_name" \
    --budget-amount=1USD \
    --filter-projects="projects/$PROJECT_ID" \
    --credit-types-treatment=include-all-credits \
    --threshold-rule=percent=0.01 \
    --threshold-rule=percent=0.5 \
    --threshold-rule=percent=1.0
fi

cat <<EOF

==> Spend cap: set it in the console (this script can't verify it)
  1. Billing > Budgets & alerts > Create budget.
  2. Scope: project $PROJECT_ID only; services: Cloud Run only.
  3. Period: monthly. Amount: 1 USD. Credits: none subtracted (gross).
  4. Turn on "Spend cap" (pause usage when the budget is reached).
  5. Save, then confirm it's listed with the spend cap on.
  While the cap is in force, Cloud Run answers 5xx until the next month or
  until you lift it (README, "Lifting the spend cap").
EOF
