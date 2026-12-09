#!/bin/sh
# Runs once, when the compose database is first created: the two logins OpenPixel Cloud uses.
#   openpixel_owner  owns the database and runs migrations (DATABASE_MIGRATION_URL)
#   openpixel_app    the server itself: data only (DATABASE_URL); `openpixel-cloud migrate` grants it what it needs
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v owner_pw="$OPENPIXEL_OWNER_PASSWORD" -v app_pw="$OPENPIXEL_APP_PASSWORD" -v db="$POSTGRES_DB" <<'SQL'
CREATE ROLE openpixel_owner LOGIN PASSWORD :'owner_pw';
CREATE ROLE openpixel_app LOGIN PASSWORD :'app_pw';
ALTER DATABASE :"db" OWNER TO openpixel_owner;
ALTER SCHEMA public OWNER TO openpixel_owner;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO openpixel_app;
SQL
