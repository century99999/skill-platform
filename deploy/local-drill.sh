#!/usr/bin/env bash
set -euo pipefail
umask 077

[[ $# -eq 2 ]] || { printf '%s\n' 'Usage: local-drill.sh LOCAL_API_IMAGE LOCAL_ADMIN_IMAGE' >&2; exit 2; }
api=$1
admin=$2
case "$api $admin" in *[!a-zA-Z0-9_./:\ -]*) exit 2 ;; esac
docker image inspect "$api" "$admin" >/dev/null
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/skill-prod-drill.XXXXXX")
id=$(basename "$work" | cut -d. -f2 | tr '[:upper:]' '[:lower:]')
export COMPOSE_PROJECT_NAME="skill-drill-$id"
export DEPLOY_PULL_IMAGES=no
export DEPLOY_HEALTH_TIMEOUT=80
postgres="skill-drill-$id-db"
redis="skill-drill-$id-cache"
network="${COMPOSE_PROJECT_NAME}_app"
config="$work/config.env"
release="$work/release.env"
bad="skill-drill-admin:broken-$id"
next="skill-drill-admin:next-$id"

stack() {
  docker compose --env-file "$config" --env-file "$release" -f "$here/docker-compose.prod.yml" "$@"
}
cleanup() {
  if [[ -s $config && -s $release ]]; then stack down --volumes --remove-orphans >/dev/null 2>&1 || true; fi
  for container in "$postgres" "$redis"; do docker rm -f "$container" >/dev/null 2>&1 || true; done
  docker network rm "$network" >/dev/null 2>&1 || true
  docker image rm "$bad" "$next" >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT

port=${DRILL_EDGE_PORT:-18180}
printf 'DEPLOY_ENV=staging\nEDGE_BIND_IP=127.0.0.1\nEDGE_PORT=%s\nTRUSTED_CLB_CIDR=127.0.0.1/32\nAPI_ENV_FILE=%s\nGATEWAY_ENV_FILE=%s\n' \
  "$port" "$work/api.env" "$work/gateway.env" >"$config"
printf 'API_IMAGE=%s\nADMIN_IMAGE=%s\n' "$api" "$admin" >"$release"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=Local drill fixture' \
  -keyout "$work/local-key.pem" -out "$work/local-cert.pem" 2>"$work/openssl.log"
node - "$work" "$port" <<'JS'
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const [dir, port] = process.argv.slice(2);
const pem = fs.readFileSync(path.join(dir, 'local-key.pem'), 'utf8');
const cert = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'local-cert.pem')));
const appleKey = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
  .export({ format: 'pem', type: 'pkcs8' });
const value = () => crypto.randomBytes(32).toString('hex');
const callback = (channel) => `https://drill.example.invalid/api/v1/payments/${channel}/notify`;
const config = {
  DATABASE_URL: 'postgresql://drill:local-drill-only@drill-db:5432/drill',
  REDIS_URL: 'redis://drill-cache:6379',
  ADMIN_ORIGIN: `https://drill.example.invalid:${port}`,
  JWT_ACCESS_SECRET: value(), FIELD_ENCRYPTION_KEY: value(), FIELD_HASH_KEY: value(),
  REQUEST_SIGNING_SECRET: value(), METRICS_TOKEN: value(),
  SMS_PROVIDER: 'tencent', OAUTH_PROVIDER: 'real', DEVICE_RISK_PROVIDER: 'tencent',
  STORAGE_PROVIDER: 'cloud', CONTENT_AUDIT_PROVIDER: 'tencent', FACE_VERIFY_PROVIDER: 'tencent',
  MAP_PROVIDER: 'tencent', IM_PROVIDER: 'tencent', PUSH_PROVIDER: 'real',
  PAYMENT_PROVIDER: 'real', APPLE_IAP_PROVIDER: 'apple', APPLE_IAP_ENVIRONMENT: 'sandbox',
  TENCENT_CLOUD_SECRET_ID: 'local-fixture', TENCENT_CLOUD_SECRET_KEY: value(),
  COS_REGION: 'ap-beijing', COS_PUBLIC_BUCKET: 'drill-public-1250000000', COS_PRIVATE_BUCKET: 'drill-private-1250000000',
  TENCENT_SMS_REGION: 'ap-guangzhou', TENCENT_SMS_SDK_APP_ID: '1',
  TENCENT_SMS_SIGN_NAME: 'drill', TENCENT_SMS_TEMPLATE_ID: '1',
  TENCENT_MODERATION_REGION: 'ap-guangzhou', TENCENT_FACE_RULE_ID: '1',
  TENCENT_FACE_REDIRECT_URL: 'https://drill.example.invalid/api/v1/identity/face/redirect',
  FACE_CALLBACK_SECRET: value(), TENCENT_MAP_API_KEY: value(),
  TENCENT_IM_SDK_APP_ID: '1400000000', TENCENT_IM_SIGNING_KEY: value(), TENCENT_IM_CALLBACK_TOKEN: value(),
  JPUSH_APP_KEY: 'local-fixture', JPUSH_MASTER_SECRET: value(), JPUSH_APNS_PRODUCTION: 'false', JPUSH_SUPPORT_ALIASES: 'drill-support',
  ALIPAY_ENVIRONMENT: 'sandbox', ALIPAY_APP_ID: '2014072300007148', ALIPAY_SELLER_ID: '2088111111111111',
  ALIPAY_PRIVATE_KEY: pem, ALIPAY_PLATFORM_PUBLIC_KEY: cert.publicKey.export({ type: 'spki', format: 'pem' }),
  ALIPAY_NOTIFY_URL: callback('alipay'), ALIPAY_MAX_SPLIT_BPS: '10000',
  WECHAT_PAY_APP_ID: 'wx1234567890abcdef', WECHAT_PAY_MERCHANT_ID: '1900000001',
  WECHAT_PAY_MERCHANT_SERIAL: 'AA11BB22CC33', WECHAT_PAY_PRIVATE_KEY: pem, WECHAT_PAY_PLATFORM_KEYS: JSON.stringify({
    PUB_KEY_ID_fixture: cert.publicKey.export({ type: 'spki', format: 'pem' }),
  }),
  WECHAT_PAY_API_V3_KEY: value().slice(0, 32), WECHAT_PAY_NOTIFY_URL: callback('wechat'), WECHAT_PAY_MAX_SPLIT_BPS: '10000',
  APPLE_IAP_BUNDLE_ID: 'com.example.drill', APPLE_IAP_ROOT_CERTIFICATES: cert.raw.toString('base64'),
  APPLE_IAP_API_KEY_ID: 'fixture-key', APPLE_IAP_ISSUER_ID: 'fixture-issuer', APPLE_IAP_API_PRIVATE_KEY: appleKey,
  APPLE_LOGIN_AUDIENCES: 'com.example.drill', WECHAT_LOGIN_APP_ID: 'wx1234567890abcdef',
  WECHAT_LOGIN_APP_SECRET: value(), TENCENT_CAPTCHA_APP_ID: '1000000000', TENCENT_CAPTCHA_APP_SECRET: value(),
  ACCOUNT_JOBS_ENABLED: 'false', ORDER_JOBS_ENABLED: 'false',
};
const lines = Object.entries(config).map(([key, val]) => {
  const text = String(val);
  return `${key}='${text}'`;
});
fs.writeFileSync(path.join(dir, 'api.env'), lines.join('\n') + '\n');
fs.writeFileSync(path.join(dir, 'gateway.env'), `REQUEST_SIGNING_SECRET=${config.REQUEST_SIGNING_SECRET}\n`);
JS

stack config --quiet
stack create
docker run -d --name "$postgres" --network "$network" --network-alias drill-db \
  --platform "${DRILL_POSTGIS_PLATFORM:-linux/amd64}" -e POSTGRES_DB=drill -e POSTGRES_USER=drill \
  -e POSTGRES_PASSWORD=local-drill-only postgis/postgis:16-3.5 >/dev/null
docker run -d --name "$redis" --network "$network" --network-alias drill-cache redis:7.4-alpine >/dev/null
for attempt in {1..40}; do
  if docker exec "$postgres" pg_isready -U drill -d drill >/dev/null; then break; fi
  sleep 2
done
docker exec "$postgres" pg_isready -U drill -d drill >/dev/null

"$here/release.sh" "$config" "$work/state" deploy "$api" "$admin"
curl -fSs --max-time 5 "http://127.0.0.1:$port/health/ready" | grep -q '"ok"'
curl -fSs --max-time 5 "http://127.0.0.1:$port/api/v1/config" | grep -q '"code":0'
[[ $(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/metrics") == 404 ]]
[[ $(curl -sS -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$port/api/v1/dev/payments/1/succeed") == 404 ]]
printf '%s\n' 'Production Compose migration, health, signing proxy and private metrics: passed'

docker tag "$admin" "$next"
"$here/release.sh" "$config" "$work/state" deploy "$api" "$next"
"$here/release.sh" "$config" "$work/state" rollback
grep -qx "ADMIN_IMAGE=$admin" "$work/state/current.env"

printf 'FROM %s\nHEALTHCHECK --interval=1s --timeout=1s --retries=1 CMD false\n' "$admin" |
  docker build -t "$bad" - >/dev/null
if "$here/release.sh" "$config" "$work/state" deploy "$api" "$bad"; then
  printf '%s\n' 'Failed health check unexpectedly accepted.' >&2; exit 1
fi
grep -qx "ADMIN_IMAGE=$admin" "$work/state/current.env"
curl -fSs --max-time 5 "http://127.0.0.1:$port/health/ready" >/dev/null
curl -fSs --max-time 5 "http://127.0.0.1:$port/" | grep -qi '<html'
printf '%s\n' 'Manual rollback and automatic rollback after a failing health check: passed'

docker exec "$postgres" psql -U drill -d drill -v ON_ERROR_STOP=1 -c \
  "insert into app_configs (key,value) values ('m10_restore_probe','{\"verified\":true}');"
target="local_restore_${id}"
docker exec "$postgres" createdb -U drill "$target"
backup='postgresql://drill:local-drill-only@drill-db:5432/drill'
restore="postgresql://drill:local-drill-only@drill-db:5432/$target"
docker run --rm --network "$network" --platform "${DRILL_POSTGIS_PLATFORM:-linux/amd64}" \
  -v "$here:/scripts:ro" -v "$work:/work" -e BACKUP_DATABASE_URL="$backup" -e RESTORE_DATABASE_URL="$restore" \
  --entrypoint bash postgis/postgis:16-3.5 -c 'bash /scripts/backup.sh /work/drill.dump && bash /scripts/restore.sh /work/drill.dump'
[[ $(docker exec "$postgres" psql -U drill -d "$target" -XAt -c "select value->>'verified' from app_configs where key='m10_restore_probe'") == true ]]
printf '%s\n' 'PostgreSQL archive checksum and isolated restore data verification: passed'
