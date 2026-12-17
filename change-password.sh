#!/usr/bin/env bash
# Changes the web UI login password (APP_PASSWORD in .env), logs out all existing sessions and recreates the
# kanban container so the new password takes effect.
#
#   ./change-password.sh                  # asks for the new password twice
#   ./change-password.sh --stdin < file   # reads it from stdin (first line)
#   options: --env-file FILE (default: .env next to this script), --no-restart
#
# Several instances (docs/configuration.md): run it in the instance's directory / with its --env-file.
set -euo pipefail

cd "$(dirname "$0")"
ENV_FILE=".env"
RESTART=1
FROM_STDIN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --env-file) ENV_FILE="${2:?--env-file needs a file}"; shift 2 ;;
    --no-restart) RESTART=0; shift ;;
    --stdin) FROM_STDIN=1; shift ;;
    -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE found (in $(pwd))." >&2; exit 1; }
[ -w "$ENV_FILE" ] || { echo "$ENV_FILE is not writable — run as its owner (or with sudo)." >&2; exit 1; }

if [ "$FROM_STDIN" = 1 ]; then
  IFS= read -r PW || true
else
  IFS= read -rsp "New password: " PW; echo
  IFS= read -rsp "Repeat:       " PW2; echo
  [ "$PW" = "$PW2" ] || { echo "Passwords do not match — nothing changed." >&2; exit 1; }
fi

# Written single-quoted: taken literally by docker compose and dotenv ($, #, spaces …) — so no ' allowed
if [ "${#PW}" -lt 8 ]; then echo "Password too short (min. 8 characters) — nothing changed." >&2; exit 1; fi
case "$PW" in *"'"*) echo "The password must not contain ' — nothing changed." >&2; exit 1 ;; esac
case "$PW" in *[[:cntrl:]]*) echo "The password must not contain control characters — nothing changed." >&2; exit 1 ;; esac

# Replace APP_PASSWORD in place (other lines, order and file permissions stay); append when missing
TMP="$(mktemp "${ENV_FILE}.XXXXXX")"
trap 'rm -f "$TMP"' EXIT
NEWPW="$PW" awk '
  BEGIN { line = "APP_PASSWORD='\''" ENVIRON["NEWPW"] "'\''"; done = 0 }
  /^[[:space:]]*(export[[:space:]]+)?APP_PASSWORD[[:space:]]*=/ { if (!done) { print line; done = 1 } ; next }
  { print }
  END { if (!done) print line }
' "$ENV_FILE" > "$TMP"
cat "$TMP" > "$ENV_FILE"
echo "APP_PASSWORD updated in $ENV_FILE."

# Log out all sessions issued so far (backend/auth.js reads data/session-revocation.json at startup)
DATA_DIR="$(grep -E '^[[:space:]]*DATA_DIR=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d "\"'" || true)"
DATA_DIR="${DATA_DIR:-./data}"
if [ -d "$DATA_DIR" ]; then
  REV="$DATA_DIR/session-revocation.json"
  printf '{"revokedBefore":%s}' "$(($(date +%s) * 1000))" > "$REV" 2>/dev/null \
    && { [ "$(id -u)" != 0 ] || chown --reference="$DATA_DIR" "$REV"; } \
    && echo "Existing sessions revoked." \
    || echo "Could not write $REV — existing sessions stay valid until they expire." >&2
fi

if [ "$RESTART" = 1 ]; then
  if command -v docker >/dev/null && docker compose --env-file "$ENV_FILE" ps -q kanban 2>/dev/null | grep -q .; then
    # up (not restart): recreates the container so it reads the changed env file
    docker compose --env-file "$ENV_FILE" up -d kanban
    echo "Container recreated — the new password is active."
  else
    echo "No running kanban container found — restart the app (npm start / docker compose up -d) to use the new password."
  fi
else
  echo "Not restarted — the new password is active after the next app restart."
fi
