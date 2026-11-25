#!/bin/sh
# Run once by the `certs` service: a private CA and a MySQL server certificate
# for the name `mysql`, so the app can keep VAULT_DB_TLS=required and verify
# the server (SPEC-key-vault.md, "Configuration"). Existing certs are kept.
set -eu

dir=/certs
if [ -s "$dir/server-cert.pem" ]; then
  echo "MySQL TLS certificates already exist"
  exit 0
fi

umask 077
openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj "/CN=xbit vault CA" \
  -keyout "$dir/ca-key.pem" -out "$dir/ca.pem" 2>/dev/null
openssl req -newkey rsa:3072 -nodes -subj "/CN=mysql" \
  -keyout "$dir/server-key.pem" -out "$dir/server.csr" 2>/dev/null
printf 'subjectAltName=DNS:mysql\nextendedKeyUsage=serverAuth\n' >"$dir/ext.cnf"
openssl x509 -req -in "$dir/server.csr" -CA "$dir/ca.pem" -CAkey "$dir/ca-key.pem" \
  -CAcreateserial -days 825 -extfile "$dir/ext.cnf" -out "$dir/server-cert.pem" 2>/dev/null
rm -f "$dir/server.csr" "$dir/ext.cnf" "$dir/ca.srl" "$dir/ca-key.pem"

# mysqld runs as uid 999 and needs the key; the app (uid 1000) needs only ca.pem.
chown 999:999 "$dir/server-key.pem" "$dir/server-cert.pem"
chmod 600 "$dir/server-key.pem"
chmod 644 "$dir/server-cert.pem" "$dir/ca.pem"
echo "Generated MySQL TLS certificates"
