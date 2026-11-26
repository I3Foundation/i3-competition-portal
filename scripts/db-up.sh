#!/usr/bin/env bash
# Starts local MongoDB and applies collections + indexes + seed.
#   pnpm db:up       -- start (no-op if already running)
#   pnpm db:reset    -- destroy and rebuild from scratch
#
# Runs as a single-node replica set because transactions need one, and with
# auth on so the restricted i3_app user behaves exactly as it will on Atlas.
set -euo pipefail

NAME=i3-portal-db
PORT=57017
ADMIN_URI="mongodb://root:pw@localhost:$PORT/?authSource=admin&directConnection=true"

if [[ "${1:-}" == "--reset" ]]; then
  docker rm -f "$NAME" >/dev/null 2>&1 || true
fi

if docker ps --format '{{.Names}}' | grep -qx "$NAME"; then
  echo "mongodb already running"
  exit 0
fi

docker rm -f "$NAME" >/dev/null 2>&1 || true
echo "starting mongodb on :$PORT ..."
# A replica set with auth needs a keyfile; it only has to be readable by mongod.
docker run -d --name "$NAME" -p "$PORT:27017" \
  -e MONGO_INITDB_ROOT_USERNAME=root -e MONGO_INITDB_ROOT_PASSWORD=pw \
  --entrypoint bash mongo:8 -c '
    openssl rand -base64 756 > /etc/mongo-keyfile
    chmod 400 /etc/mongo-keyfile && chown mongodb:mongodb /etc/mongo-keyfile
    exec docker-entrypoint.sh mongod --replSet rs0 --keyFile /etc/mongo-keyfile --bind_ip_all' >/dev/null

mongosh_root() { docker exec "$NAME" mongosh --quiet -u root -p pw --authenticationDatabase admin "$@"; }

for _ in $(seq 1 60); do
  mongosh_root --eval 'db.runCommand({ ping: 1 }).ok' >/dev/null 2>&1 && break
  sleep 1
done

mongosh_root --eval 'try { rs.status() } catch { rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "localhost:27017" }] }) }' >/dev/null
for _ in $(seq 1 30); do
  [[ "$(mongosh_root --eval 'db.hello().isWritablePrimary' 2>/dev/null)" == "true" ]] && break
  sleep 1
done

export MONGODB_ADMIN_URI="$ADMIN_URI"
echo "  applying collections, validators, indexes"
pnpm exec tsx scripts/mongo-init.ts --app-user
echo "  seeding"
pnpm exec tsx scripts/seed.ts

echo "ready -> mongodb://i3_app:apppw@localhost:$PORT/i3?authSource=i3&directConnection=true"
