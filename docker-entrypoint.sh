#!/bin/sh
set -e
node src/utils/migrate.js
exec node src/server.js
