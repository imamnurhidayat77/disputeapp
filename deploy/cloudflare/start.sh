#!/bin/sh
# The container disk is empty on every start: restore the database from R2 (if a replica exists),
# then run the app under Litestream, which streams every change back to R2 and does a final sync
# when Cloudflare stops the container (SIGTERM).
set -eu
litestream restore -if-db-not-exists -if-replica-exists /data/platform.db
exec litestream replicate -exec "node --import tsx server/index.ts"
