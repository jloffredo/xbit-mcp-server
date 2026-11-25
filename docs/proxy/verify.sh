#!/usr/bin/env bash
# Checks the example proxy configs (SPEC-http-transport.md, "Proxy requirements"):
#   1. a token never appears in the proxy's logs (access and error), including
#      in a mistyped path, in a query string, and when the upstream is down;
#   2. the original Host reaches the upstream, and X-Forwarded-For is set.
#
# Runs Caddy and nginx in Docker (host network, Linux) with TLS, in front of a
# stub upstream, using copies of the example configs with only the site name,
# ports and certificate paths changed. Needs docker, node, openssl and curl.
#
#   bash docs/proxy/verify.sh

set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
PROXY_PORT="${PROXY_PORT:-18443}"
UPSTREAM_PORT="${UPSTREAM_PORT:-18080}"
CADDY_IMAGE="${CADDY_IMAGE:-caddy:2}"
NGINX_IMAGE="${NGINX_IMAGE:-nginx:1.27-alpine}"
TOKEN="xbv1_$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')"
upstream_pid=""
container=""

cleanup() {
  [[ -n "$container" ]] && docker rm -f "$container" >/dev/null 2>&1 || true
  [[ -n "$upstream_pid" ]] && kill "$upstream_pid" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
  -addext subjectAltName=DNS:localhost \
  -keyout "$work/privkey.pem" -out "$work/fullchain.pem" 2>/dev/null
chmod 644 "$work/privkey.pem"

# Stub upstream: records the Host and X-Forwarded-For it receives, answers 404.
cat >"$work/upstream.mjs" <<'EOF'
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
const [port, file] = process.argv.slice(2);
createServer((req, res) => {
  appendFileSync(file, JSON.stringify({ host: req.headers.host, xff: req.headers["x-forwarded-for"] ?? null }) + "\n");
  res.writeHead(404, { "content-type": "application/json" });
  res.end('{"jsonrpc":"2.0","error":{"code":-32001,"message":"Not found"},"id":null}');
}).listen(Number(port), "127.0.0.1");
EOF

start_upstream() {
  : >"$work/seen.jsonl"
  node "$work/upstream.mjs" "$UPSTREAM_PORT" "$work/seen.jsonl" &
  upstream_pid=$!
  for _ in $(seq 50); do
    curl -s -o /dev/null "http://127.0.0.1:$UPSTREAM_PORT/" && return
    sleep 0.1
  done
  fail "stub upstream did not start"
}

stop_upstream() {
  kill "$upstream_pid"
  wait "$upstream_pid" 2>/dev/null || true
  upstream_pid=""
}

base="https://localhost:$PROXY_PORT"
request() { # method path → status code
  curl -sk -o /dev/null -w '%{http_code}' -X "$1" \
    -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
    --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' "$base$2"
}

check_proxy() { # name
  local name="$1"
  for _ in $(seq 100); do
    [[ "$(curl -sk -o /dev/null -w '%{http_code}' "$base/healthz")" == "404" ]] && break
    sleep 0.2
  done

  [[ "$(request POST "/mcp/$TOKEN")" == "404" ]] || fail "$name: request through the proxy failed"
  request POST "/mcp/$TOKEN?token=$TOKEN" >/dev/null
  request GET "/mpc/$TOKEN" >/dev/null # mistyped path

  local seen
  seen="$(tail -n 1 "$work/seen.jsonl")"
  grep -q "\"host\":\"localhost:$PROXY_PORT\"" <<<"$seen" || fail "$name: upstream did not get the original Host: $seen"
  grep -q '"xff":"' <<<"$seen" || fail "$name: upstream did not get X-Forwarded-For: $seen"

  stop_upstream
  local down
  down="$(request POST "/mcp/$TOKEN")"
  [[ "$down" == "502" ]] || fail "$name: expected 502 with the upstream down, got $down"
  sleep 0.5

  local logs
  logs="$(docker logs "$container" 2>&1)"
  if grep -qF -- "$TOKEN" <<<"$logs"; then
    grep -nF -- "$TOKEN" <<<"$logs" | sed "s/$TOKEN/<TOKEN>/g" >&2
    fail "$name: token found in proxy logs (lines above, token masked)"
  fi
  grep -qF "[redacted]" <<<"$logs" || fail "$name: no redacted access-log lines found"

  echo "PASS $name: token absent from all logs (4 requests, incl. upstream down); Host and X-Forwarded-For forwarded"
  echo "  access log lines:"
  grep -F "[redacted]" <<<"$logs" | sed 's/^/    /' | cut -c1-220
  docker rm -f "$container" >/dev/null
  container=""
}

# Caddy: the example, with the site name, upstream port and certificate swapped.
start_upstream
sed -e "0,/^{\$/s//{\n\tadmin off\n\tauto_https disable_redirects/" \
  -e "s|^mcp.example.org {|localhost:$PROXY_PORT {\n\ttls /certs/fullchain.pem /certs/privkey.pem|" \
  -e "s|127.0.0.1:3000|127.0.0.1:$UPSTREAM_PORT|" "$here/Caddyfile.example" >"$work/Caddyfile"
container="xbit-proxy-verify-caddy"
docker run -d --rm --name "$container" --network host \
  -v "$work/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$work:/certs:ro" "$CADDY_IMAGE" >/dev/null
check_proxy caddy

# nginx: the example, with the port, server name, upstream port and certificate paths swapped.
start_upstream
sed -e "s|listen 443 ssl;|listen $PROXY_PORT ssl;|" \
  -e "s|server_name mcp.example.org;|server_name localhost;|" \
  -e "s|127.0.0.1:3000|127.0.0.1:$UPSTREAM_PORT|" \
  -e "s|/etc/ssl/xbit/|/certs/|" "$here/nginx.conf.example" >"$work/nginx.conf"
container="xbit-proxy-verify-nginx"
docker run -d --rm --name "$container" --network host \
  -v "$work/nginx.conf:/etc/nginx/conf.d/default.conf:ro" -v "$work:/certs:ro" "$NGINX_IMAGE" >/dev/null
check_proxy nginx

echo "All proxy checks passed."
