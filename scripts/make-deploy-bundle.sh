#!/usr/bin/env bash
# Puts everything the server needs in one folder to copy over (relay/README.md, trainworld/deploy/compose.yml):
#
#   scripts/make-deploy-bundle.sh --host trains.example.org [--admin NAME] [--out DIR] [--no-build] [--show-codes]
#
#   --host     the address the game is served on (a DNS record for it must point at the server)
#   --admin    the first administrator's name (default: admin); its password is made at random. The users are added
#              and deleted on the admin page afterwards, not here
#   --out      the folder to write (default: ../trains-deploy, outside the repository)
#   --no-build use the game build already in trainworld/app/dist instead of building it again
#   --show-codes print the administrator's password and the sign-in and admin addresses (default: not printed)
#
# The folder gets: compose.yml, relay/ (the relay's code and Dockerfile), dist/ (the built game), data-cache/, data/
# (the users and their saved games, made on the server) and a `.env` with the administrator's password, a cookie
# secret and secret sign-in and admin paths. An existing `.env` is kept (only the host and the data version in it
# are updated), so a later run on the same folder updates the game without changing them. Copy the folder to the
# server, then there: chown 1000:1000 data-cache data && docker compose up -d --build

set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

HOST=""; ADMIN="admin"; OUT=""; BUILD=1; SHOW=0
usage() { sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST="${2:-}"; shift 2 ;;
    --admin) ADMIN="${2:-}"; shift 2 ;;
    --out) OUT="${2:-}"; shift 2 ;;
    --no-build) BUILD=0; shift ;;
    --show-codes) SHOW=1; shift ;;
    *) usage ;;
  esac
done
[ -n "$HOST" ] || usage
OUT="${OUT:-../trains-deploy}"
VERSION=$(tr -d '\r\n' < trainworld/data-version.txt)

rand() { node -e 'process.stdout.write(require("crypto").randomBytes(Number(process.argv[1])).toString(process.argv[2]))' "$1" "$2"; }

if [ "$BUILD" = 1 ]; then
  echo "== Building the game"
  (cd trainworld/app && npm run build)
fi
[ -d trainworld/app/dist ] || { echo "No trainworld/app/dist: run without --no-build."; exit 1; }

echo "== Assembling $OUT"
mkdir -p "$OUT/relay" "$OUT/dist" "$OUT/data-cache" "$OUT/data"
for f in trainworld/relay/*.mjs trainworld/relay/package.json trainworld/relay/package-lock.json trainworld/relay/Dockerfile; do [ "$(basename "$f")" = test.mjs ] || cp "$f" "$OUT/relay/$(basename "$f")"; done
rm -rf "$OUT/dist"
mkdir -p "$OUT/dist"
cp -r trainworld/app/dist/. "$OUT/dist/"
cp trainworld/deploy/compose.yml "$OUT/compose.yml"

ENV="$OUT/.env"
if [ -f "$ENV" ]; then
  echo "== Keeping the passwords and paths in the existing .env; updating the host and data version"
  sed -i "s|^TRAINS_HOST=.*|TRAINS_HOST=$HOST|; s|^TW_DATA_VERSION=.*|TW_DATA_VERSION=$VERSION|" "$ENV"
else
  ADMIN=$(printf '%s' "$ADMIN" | tr -d ' :,')
  [ -n "$ADMIN" ] || { echo "No usable name in --admin."; exit 1; }
  {
    echo "TRAINS_HOST=$HOST"
    echo "TW_ADMIN_NAME=$ADMIN"
    echo "TW_ADMIN_PASSWORD=$(rand 15 base64url)"
    echo "TW_ADMIN_PATH=/$(rand 9 hex)"
    echo "TW_SECRET=$(rand 48 hex)"
    echo "TW_LOGIN_PATH=/$(rand 9 hex)"
    echo "TW_DATA_VERSION=$VERSION"
  } > "$ENV"
  chmod 600 "$ENV" 2>/dev/null || true
  echo "== Wrote $ENV with a random administrator password (it is not printed; keep it out of git)"
fi

cat > "$OUT/INSTALL.txt" <<'EOF'
On the server (Docker and the external network "proxy" that Traefik uses are assumed):

  scp -r trains-deploy you@server:/opt/trains        (or rsync, or any way you copy files)
  ssh you@server
  cd /opt/trains
  chown 1000:1000 data-cache data
  docker compose up -d --build
  docker compose logs -f trains                      (it prints "trainsworld relay on ...")

Then open https://<host>/ : a plain 404 is right. https://<host>/<TW_LOGIN_PATH from .env> is the sign-in page.
Open https://<host>/<TW_ADMIN_PATH from .env>, sign in as TW_ADMIN_NAME with TW_ADMIN_PASSWORD, and add a user (a
name and a password) for each friend; give them the sign-in address and their password. Their saved games are kept
per user in the data folder (back it up). The administrator's password in .env only makes the first administrator:
change it on the admin page afterwards.

Updating the game later: run scripts/make-deploy-bundle.sh again with the same --out, copy the folder over, and
`docker compose up -d --build`. Taking a friend's access away: delete their user on the admin page (their saved games go
with it).
EOF

echo
echo "Done: $OUT"
echo "  host:     https://$HOST/"
echo "  data:     $VERSION"
if [ "$SHOW" = 1 ]; then
  echo "  sign-in:  https://$HOST$(grep '^TW_LOGIN_PATH=' "$ENV" | cut -d= -f2-)"
  echo "  admin:    https://$HOST$(grep '^TW_ADMIN_PATH=' "$ENV" | cut -d= -f2-)"
  echo "  name:     $(grep '^TW_ADMIN_NAME=' "$ENV" | cut -d= -f2-)"
  echo "  password: $(grep '^TW_ADMIN_PASSWORD=' "$ENV" | cut -d= -f2-)"
else
  echo "  the administrator's password and the paths are in $ENV (run again with --show-codes to print them)"
fi
