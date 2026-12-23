#!/bin/sh
# First start of compose.yml: generates the database passwords, connection URLs and the
# connector key once, in the `secrets` volume, each file readable only by the service
# that uses it. Later starts keep them, and add a secret that a new release needs.
set -eu
root=/run/scalengi
random() { od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'; }
write() { # path owner content
  mkdir -p "$(dirname "$root/$1")"
  chmod 0711 "$(dirname "$root/$1")"
  printf '%s' "$3" > "$root/$1"
  chown "$2" "$root/$1"
  chmod 0400 "$root/$1"
}
# Encrypts the second factors of the accounts. Never replaced: they could not be read.
[ -s "$root/identity/encryption-key" ] || write identity/encryption-key 10002:10002 "$(random 32)"
[ -f "$root/.generated" ] && exit 0
admin=$(random 24); migrator=$(random 24); app=$(random 24)
identity_migrator=$(random 24); identity_app=$(random 24)
# One user per reader: PostgreSQL runs as 70, the Core as 10001, the identity service
# as 10002, and each migration service as its own user. No service reads another's.
write database/admin 70:70 "$admin"
write database/migrator 70:70 "$migrator"
write database/app 70:70 "$app"
write database/identity-migrator 70:70 "$identity_migrator"
write database/identity-app 70:70 "$identity_app"
write core/database-url 10001:10001 "postgresql://scalengi_app:$app@database:5432/scalengi"
write core/connector-key 10001:10001 "$(random 32)"
write core-migrate/migration-url 10003:10003 "postgresql://scalengi_migrator:$migrator@database:5432/scalengi"
write identity/database-url 10002:10002 "postgresql://identity_app:$identity_app@database:5432/scalengi_identity"
write identity-migrate/migration-url 10004:10004 "postgresql://identity_migrator:$identity_migrator@database:5432/scalengi_identity"
touch "$root/.generated"
echo "Secrets generated."
