#!/bin/sh
# `npm run test:smoke`: the self-host path end to end, in Docker. A fresh `docker compose up` with empty Stripe keys,
# then: /ready, discovery (billing off), create-admin, the admin signs in and gets a bearer token, /api/me says
# serverAdmin, a new person signs up and can't sign in before verifying. Leaves nothing behind.
set -eu
cd "$(dirname "$0")/.."
PROJECT="opcloud-smoke-$$"
PORT="${SMOKE_PORT:-18080}"
ENV_FILE="$(mktemp)"
rnd() { node -e "process.stdout.write(require('crypto').randomBytes(24).toString('hex'))"; }
cleanup() {
  docker compose -p "$PROJECT" --env-file "$ENV_FILE" logs cloud > "${SMOKE_LOG:-/dev/null}" 2>&1 || true
  docker compose -p "$PROJECT" --env-file "$ENV_FILE" down -v --remove-orphans >/dev/null 2>&1 || true
  rm -f "$ENV_FILE" .env.smoke
}
trap cleanup EXIT INT TERM

{
  echo "PUBLIC_URL=http://localhost:$PORT"
  echo "OPENPIXEL_PORT=$PORT"
  echo "AUTH_SECRET=$(rnd)$(rnd)"
  echo "POSTGRES_PASSWORD=$(rnd)"
  echo "OPENPIXEL_OWNER_PASSWORD=$(rnd)"
  echo "OPENPIXEL_APP_PASSWORD=$(rnd)"
  echo "SIGNUPS=open"
  echo "STRIPE_SECRET_KEY="
  echo "STRIPE_WEBHOOK_SECRET="
  echo "OPENPIXEL_IMAGE=${OPENPIXEL_IMAGE:-openpixel-cloud:smoke}"
} > "$ENV_FILE"
# compose.yml reads `env_file: .env` for the container; point it at the same values.
cp "$ENV_FILE" .env.smoke
export COMPOSE_FILE=compose.yml
sed 's/env_file: .env/env_file: .env.smoke/' compose.yml > compose.smoke.yml
trap 'cleanup; rm -f compose.smoke.yml' EXIT INT TERM
C="docker compose -p $PROJECT --env-file $ENV_FILE -f compose.smoke.yml"

if [ -n "${OPENPIXEL_IMAGE:-}" ]; then $C up -d --no-build --wait; else $C up -d --build --wait; fi

URL="http://localhost:$PORT"
fail() { echo "smoke: $*" >&2; exit 1; }
for i in $(seq 1 60); do
  curl -fsS "$URL/ready" >/dev/null 2>&1 && break
  [ "$i" = 60 ] && fail "/ready never answered"
  sleep 1
done
echo "smoke: /ready ok"

curl -fsS "$URL/.well-known/openpixel-cloud" | grep -q '"billing":false' || fail "discovery should say billing is off"
echo "smoke: discovery ok (billing off)"

ADMIN_EMAIL="admin-$$@example.com"
ADMIN_PASSWORD="$(rnd)"
printf '%s\n' "$ADMIN_PASSWORD" | $C exec -T cloud openpixel-cloud create-admin --email "$ADMIN_EMAIL" --name "Smoke Admin" >/dev/null
echo "smoke: create-admin ok"

HEADERS="$(mktemp)"
STATUS="$(curl -sS -o /dev/null -D "$HEADERS" -w '%{http_code}' -H 'content-type: application/json' \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" "$URL/api/auth/sign-in/email")"
[ "$STATUS" = 200 ] || fail "admin sign-in answered $STATUS"
TOKEN="$(grep -i '^set-auth-token:' "$HEADERS" | cut -d' ' -f2- | tr -d '\r')"
rm -f "$HEADERS"
[ -n "$TOKEN" ] || fail "no bearer token after sign-in"
curl -fsS -H "authorization: Bearer $TOKEN" "$URL/api/me" | grep -q '"serverAdmin":true' || fail "/api/me should say serverAdmin"
echo "smoke: admin sign-in with bearer ok"

USER_EMAIL="person-$$@example.com"
STATUS="$(curl -sS -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "origin: $URL" \
  -d "{\"name\":\"Person\",\"email\":\"$USER_EMAIL\",\"password\":\"a long enough password\"}" "$URL/api/auth/sign-up/email")"
[ "$STATUS" = 200 ] || fail "sign-up answered $STATUS"
STATUS="$(curl -sS -o /dev/null -w '%{http_code}' -H 'content-type: application/json' \
  -d "{\"email\":\"$USER_EMAIL\",\"password\":\"a long enough password\"}" "$URL/api/auth/sign-in/email")"
[ "$STATUS" = 403 ] || fail "an unverified sign-in should answer 403, got $STATUS"
$C logs cloud 2>&1 | grep -q 'email not sent (no SMTP_URL)' || fail "the verification link should be in the log without SMTP"
echo "smoke: sign-up ok (verification required, link in the log)"
echo "smoke: passed"
