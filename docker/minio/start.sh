#!/bin/sh
# Starts MinIO, then gives it its buckets and rules (Phase 7).
# Every command is safe to run again, so a restart changes nothing.
# docker-compose calls the container "healthy" only once the LAST line of
# the setup has run (the ready marker), so `npm run db:up` and the tests
# never start before the rules are in place.
set -e
rm -f /tmp/minio-ready

minio server /data --console-address :9001 &
MINIO_PID=$!
# Stop MinIO cleanly on `docker compose down` (this shell is process 1).
trap 'kill "$MINIO_PID"' TERM INT

until mc ready local >/dev/null 2>&1; do sleep 1; done
mc alias set local http://localhost:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null

for BUCKET in ecommerce ecommerce-test; do
  mc mb --ignore-existing "local/$BUCKET"
  # Step 6: anyone may READ a file under images/ (checked WebP copies) if
  # they know its name. Nothing else is public: not incoming/ (unchecked
  # files), not the LIST of files (that would show draft products' images),
  # and nobody may write without a signed link.
  # (`mc anonymous set download` would also allow listing: too much.)
  cat > /tmp/public-images.json <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "AWS": ["*"] },
      "Action": ["s3:GetObject"],
      "Resource": ["arn:aws:s3:::$BUCKET/images/*"]
    }
  ]
}
JSON
  mc anonymous set-json /tmp/public-images.json "local/$BUCKET"
done

touch /tmp/minio-ready
wait "$MINIO_PID"
