#!/bin/sh
# Copies both databases, and the two encryption keys when they live in the `secrets`
# volume, before an upgrade changes anything. No copy, no upgrade.
#   auto            before each start: does nothing unless the version or the schema changes
#   now             a copy on request
#   list            the copies kept
#   restore <name>  puts a copy back, after a copy of the current state
set -eu
umask 077
backups=/backups
secrets=/run/scalengi
export PGHOST=database PGUSER=postgres PGCONNECT_TIMEOUT=5
[ -n "${PGPASSWORD-}" ] || PGPASSWORD=$(cat "$secrets/database/admin")
export PGPASSWORD

stop() { echo "$*" >&2; exit 1; }
query() { psql -X -A -t -v ON_ERROR_STOP=1 -d "$1" -c "$2"; }
latest() { # database table: the last migration applied, or nothing
  [ -z "$(query "$1" "SELECT to_regclass('public.$2')")" ] || query "$1" "SELECT max(version) FROM $2"
}
schema() {
  core=$(latest scalengi schema_migrations)
  identity=$(latest scalengi_identity identity_schema_versions)
  echo "${core:-none}/${identity:-none}"
}
keys() { # folder of a copy
  [ -f "$1/connector-key" ] ||
    echo "This backup does not hold the encryption keys. Keep SCALENGI_CONNECTOR_KEY and SCALENGI_AUTH_ENCRYPTION_KEY with it: without them, OData passwords and authenticator codes are lost."
}
marker() { cat "$backups/.version" 2> /dev/null || true; }
copy() { # reason
  rm -rf "$backups/.partial"
  mkdir "$backups/.partial"
  for database in scalengi scalengi_identity; do
    if ! pg_dump -d "$database" --format=custom --file="$backups/.partial/$database.dump" ||
      ! pg_restore --list "$backups/.partial/$database.dump" > /dev/null; then
      rm -rf "$backups/.partial"
      stop "The backup failed: nothing was changed. Free some disk space, then start again."
    fi
  done
  for key in core/connector-key identity/encryption-key; do
    [ ! -f "$secrets/$key" ] || cat "$secrets/$key" > "$backups/.partial/${key#*/}"
  done
  keys "$backups/.partial"
  # The last version started, unless its upgrade never went through.
  now=$(schema) version=unknown
  [ "$(marker | cut -d' ' -f2)" != "$now" ] || version=$(marker | cut -d' ' -f1)
  echo "schema $now, version $version" > "$backups/.partial/README"
  sync
  name="$(date -u +%Y%m%d-%H%M%S)-$1"
  mv "$backups/.partial" "$backups/$name"
  # The five last copies are kept.
  ls "$backups" | sort -r | tail -n +6 | while read -r old; do rm -rf "${backups:?}/$old"; done
  echo "Backup written: $name"
}

for _ in $(seq 60); do pg_isready -q && break; sleep 1; done

case "${1:-auto}" in
  auto)
    now=$(schema)
    if [ "$now" = none/none ]; then
      # The secrets are created just before the database: old secrets, or an old start
      # noted next to the copies, mean that the volume of an empty database is gone.
      if [ "${SCALENGI_NEW_DATABASE:-}" != true ] && [ -n "$(find "$secrets/.generated" "$backups/.version" -mmin +60 2> /dev/null)" ]; then
        stop "The database is empty, but this installation is not new: its volume may be lost or renamed. Put the volume or a backup back, or set SCALENGI_NEW_DATABASE=true to start from nothing."
      fi
    elif [ "$now" != "$SCALENGI_SCHEMA" ] || [ "$(marker)" != "$SCALENGI_VERSION $SCALENGI_SCHEMA" ]; then
      # Core upgraded, identity not: this version has not run, and the copy made before the
      # first attempt is the way back. New ones would push it out of the five kept.
      if [ "$(marker)" = "$SCALENGI_VERSION $SCALENGI_SCHEMA" ] && [ "${now%/*}" = "${SCALENGI_SCHEMA%/*}" ]; then
        echo "The previous attempt stopped half way: no new backup."
      elif [ "${SCALENGI_BACKUP:-}" = off ]; then
        echo "SCALENGI_BACKUP=off: no backup before this upgrade."
      else
        copy "before-$SCALENGI_VERSION"
      fi
    fi
    echo "$SCALENGI_VERSION $SCALENGI_SCHEMA" > "$backups/.version"
    ;;
  now) copy manual ;;
  list) for name in $(ls "$backups"); do echo "$name  $(cat "$backups/$name/README")"; done ;;
  restore)
    from="$backups/${2:?Give the name of a backup, see: list}"
    [ -f "$from/scalengi.dump" ] && [ -f "$from/scalengi_identity.dump" ] || stop "No backup named $2."
    for database in scalengi scalengi_identity; do pg_restore --list "$from/$database.dump" > /dev/null; done
    [ "$(query postgres "SELECT count(*) FROM pg_stat_activity WHERE usename IN ('scalengi_app','identity_app')")" = 0 ] ||
      stop "Scalengi is running. First: docker compose stop core identity"
    # Held aside: the copy of the current state must not push it out of the five kept.
    rm -rf "$backups/.restoring"
    cp -R "$from" "$backups/.restoring"
    [ "$(schema)" = none/none ] || copy before-restore
    for pair in scalengi:scalengi_migrator scalengi_identity:identity_migrator; do
      database=${pair%:*} role=${pair#*:}
      # Loading a dump keeps what a newer version added, which would block the next upgrade.
      query "$database" "DROP OWNED BY $role" > /dev/null
      pg_restore -d "$database" --role="$role" --clean --if-exists --no-owner \
        --exit-on-error --single-transaction "$backups/.restoring/$database.dump"
    done
    # A backup can predate a revocation: sessions, public links and OData tokens do not
    # come back.
    query scalengi "DELETE FROM modeling_sessions; UPDATE process_public_shares SET revoked_at = COALESCE(revoked_at, clock_timestamp()); UPDATE odata_feed_tokens SET revoked_at = COALESCE(revoked_at, clock_timestamp())" > /dev/null
    query scalengi_identity "DELETE FROM tower_sessions" > /dev/null
    for key in core/connector-key identity/encryption-key; do
      [ ! -f "$backups/.restoring/${key#*/}" ] || cmp -s "$backups/.restoring/${key#*/}" "$secrets/$key" ||
        echo "The key $key differs from the one of the backup: put it back in the secrets volume."
    done
    keys "$backups/.restoring"
    echo "Restored: $2 ($(cat "$backups/.restoring/README")). Now start the version that ran then."
    rm -rf "$backups/.restoring"
    ;;
  *) stop "Usage: auto, now, list or restore <name>" ;;
esac
