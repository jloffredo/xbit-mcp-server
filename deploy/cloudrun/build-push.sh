#!/usr/bin/env bash
# build-push.sh: build the image from the repo's Dockerfile and push it to
# Artifact Registry (SPEC-exposure X2).
#
# Touches: local Docker (build), Docker's credential config for
# <REGION>-docker.pkg.dev, and the Artifact Registry repository REPOSITORY
# (push only; guard.sh creates it). Tags the image with the current commit,
# so the working tree must be clean.
#
# Usage: deploy/cloudrun/build-push.sh [--help]    DRY_RUN=1 prints only.

# shellcheck source=common.sh
source "$(dirname "$0")/common.sh"
[[ "${1:-}" == "--help" ]] && { usage_from_header "$0"; exit 0; }

load_settings
tag="$(image_tag)"
image="$IMAGE_NAME:$tag"

if ! query gcloud artifacts repositories describe "$REPOSITORY" \
  --project="$PROJECT_ID" --location="$REGION" >/dev/null 2>&1; then
  [[ "$DRY_RUN" == "1" ]] || die "repository $REPOSITORY not found; run guard.sh first"
fi

say "Building $image"
run docker build --platform linux/amd64 --pull -t "$image" "$REPO_ROOT"

say "Pushing $image"
run gcloud auth configure-docker "$REGISTRY" --quiet
run docker push "$image"

say "Done. deploy.sh, migrate.sh and purge.sh use tag $tag (the current commit)."
