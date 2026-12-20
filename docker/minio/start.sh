#!/bin/sh
# Starts MinIO, then gives it its buckets and rules (Phase 7).
# Every command is safe to run again, so a restart changes nothing.
# docker-compose only calls the container "healthy" once the test bucket
# exists (see its healthcheck), so `npm run db:up` waits for this script.
set -e

minio server /data --console-address :9001 &
MINIO_PID=$!
# Stop MinIO cleanly on `docker compose down` (this shell is process 1).
trap 'kill "$MINIO_PID"' TERM INT

until mc ready local >/dev/null 2>&1; do sleep 1; done
mc alias set local http://localhost:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null

for BUCKET in ecommerce ecommerce-test; do
  mc mb --ignore-existing "local/$BUCKET"
done

wait "$MINIO_PID"
