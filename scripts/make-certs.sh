#!/usr/bin/env bash
# Creates the church's own certificate authority (once) and a server certificate for the runtime.
# Usage: npm run make-certs -- <hostname> <control-port-ip>
#   e.g. npm run make-certs -- control.faithchurch.internal 192.168.51.20
set -euo pipefail
HOST="${1:-control.faithchurch.internal}"
IP="${2:-}"
DIR="$(cd "$(dirname "$0")/.." && pwd)/data/certs"
mkdir -p "$DIR"; cd "$DIR"

if [ ! -f faith-root-ca.key ]; then
  echo "Creating root certificate authority (10 years)…"
  openssl genrsa -out faith-root-ca.key 4096
  openssl req -x509 -new -key faith-root-ca.key -sha256 -days 3650 \
    -subj "/CN=Faith Church Control Root CA/O=Faith Church" -out faith-root-ca.crt
  chmod 600 faith-root-ca.key
else
  echo "Using existing root CA in $DIR"
fi

SAN="DNS:${HOST}"
[ -n "$IP" ] && SAN="${SAN},IP:${IP}"
cat > server.ext <<EOF
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=${SAN}
EOF

echo "Issuing server certificate for ${SAN} (825 days, the most Apple devices accept)…"
openssl genrsa -out server.key 2048
openssl req -new -key server.key -subj "/CN=${HOST}" -out server.csr
openssl x509 -req -in server.csr -CA faith-root-ca.crt -CAkey faith-root-ca.key -CAcreateserial \
  -days 825 -sha256 -extfile server.ext -out server.crt
rm -f server.csr server.ext
chmod 600 server.key

cat <<EOF

Done. Files in $DIR
  faith-root-ca.crt  -> install on iPads, laptops and panels (trust it)
  faith-root-ca.key  -> KEEP PRIVATE and back it up offline
  server.crt/.key    -> used by the runtime

In the designer: Settings -> certificate file = data/certs/server.crt,
key file = data/certs/server.key, root CA file = data/certs/faith-root-ca.crt.
Restart the runtime. iPads can download the root from https://${HOST}:8443/ca.crt
(or http://<ip>:8080/ca.crt the first time).
EOF
