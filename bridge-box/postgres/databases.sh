#!/bin/sh
# Runs once, on an empty volume: one database and one role for each service, so
# a bridge cannot read another one's data. start.sh sets the passwords.
set -eu
for name in synapse whatsapp telegram signal; do
  # Read by psql from the environment, so no password is in a command line.
  DB_NAME=$name DB_PASSWORD=$(printenv "DB_PASSWORD_$name") \
    psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<'SQL'
\getenv name DB_NAME
\getenv password DB_PASSWORD
CREATE ROLE :"name" LOGIN PASSWORD :'password';
CREATE DATABASE :"name" OWNER :"name";
REVOKE ALL ON DATABASE :"name" FROM PUBLIC;
SQL
done
