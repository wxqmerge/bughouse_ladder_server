#!/bin/bash
# Generate bookmarks HTML for all ladder instances
# Run from: /var/www/html/
# Usage: ./deploy/create_html.sh
#
# Reads API keys from each matching instance's protected key file
# (/etc/bughouse-ladder/<instance>.env) or legacy server/.env and
# generates a Netscape bookmarks HTML file in $HOME/ with mode 0600.
# Delete it with `shred -u` after importing into the browser.
# Structure: app-name/
#             Admin/
#               - Admin (instance1)
#               - Admin (instance2)
#             User/
#               - User (instance1)
#               - User (instance2)
#             View/
#               - View (instance1)
#               - View (instance2)

BASE="/var/www/html"
DATE=$(date '+%Y-%m-%d')
OUTPUT="$HOME/ladder-bookmarks-${DATE}.html"
TS=$(date +%s)
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/ladder-env.sh"

# Detect the project repo from the directory where the script is located
CALLER_REMOTE=$(git -C "$SCRIPT_DIR" remote get-url origin 2>/dev/null)
CALLER_REPO=$(basename "$CALLER_REMOTE" .git)

if [ -z "$CALLER_REPO" ]; then
    echo "Error: could not detect git repo from $SCRIPT_DIR"
    echo "This script must be run from within a project directory."
    exit 1
fi

echo "========================================"
echo "  Create Bookmarks HTML"
echo "  Repo: $CALLER_REPO"
echo "  Output: $OUTPUT"
echo "========================================"
echo ""

# Temp files for collecting bookmarks by type
ADMIN_TMP=$(mktemp)
USER_TMP=$(mktemp)
VIEW_TMP=$(mktemp)

COUNT=0
SKIP=0

for dir in "$BASE"/*/; do
    [ -d "$dir" ] || continue
    name=$(basename "$dir")

    # Must be a git repository
    if ! git -C "$dir" remote -v &>/dev/null; then
        SKIP=$((SKIP + 1))
        continue
    fi

    # Detect repo from remote origin — must match calling project
    remote=$(git -C "$dir" remote get-url origin 2>/dev/null)
    repo=$(basename "$remote" .git)

    if [ "$repo" != "$CALLER_REPO" ]; then
        SKIP=$((SKIP + 1))
        continue
    fi

    ENV_FILE="$dir/server/.env"
    SECRET_FILE="$(ladder_secret_file_for "$name")"
    if [ ! -f "$ENV_FILE" ]; then
        echo "  ✗ $name — $ENV_FILE not found, skipping"
        SKIP=$((SKIP + 1))
        continue
    fi

    # Read keys
    ADMIN_KEY=$(ladder_read_env_value ADMIN_API_KEY "$SECRET_FILE" "$ENV_FILE" || true)
    USER_KEY=$(ladder_read_env_value USER_API_KEY "$SECRET_FILE" "$ENV_FILE" || true)

    # Find domain from nginx config
    proj_domain=""
    parent_domain=""
    for conf in /etc/nginx/sites-available/${name}.*.conf; do
        if [ -f "$conf" ]; then
            proj_domain=$(grep 'server_name' "$conf" 2>/dev/null | head -1 | tr -d '\r\n\t' | sed 's/server_name//;s/;//' | tr -s ' ' | awk '{print $1}')
            parent_domain=$(echo "$proj_domain" | tr -d '[:space:]' | sed 's/^[^.]*\.//')
            break
        fi
    done
    if [ -z "$proj_domain" ]; then
        echo "  ✗ $name — no nginx config found, skipping"
        SKIP=$((SKIP + 1))
        continue
    fi

    # Build URLs (server auto-detected from window.location.origin).
    # Root-served (no /dist/); the key rides in the #fragment so it is never
    # sent to nginx/the server — the app stores it after /api/auth/verify.
    ADMIN_URL="https://${parent_domain}/${name}/#key=${ADMIN_KEY}"
    USER_URL="https://${parent_domain}/${name}/#key=${USER_KEY}"
    VIEW_URL="https://${parent_domain}/${name}/"

    # Collect bookmarks by type
    echo "        <DT><A HREF=\"$ADMIN_URL\" ADD_DATE=\"$TS\">Admin ($name)</A>" >> "$ADMIN_TMP"
    echo "        <DT><A HREF=\"$USER_URL\" ADD_DATE=\"$TS\">User ($name)</A>" >> "$USER_TMP"
    echo "        <DT><A HREF=\"$VIEW_URL\" ADD_DATE=\"$TS\">View ($name)</A>" >> "$VIEW_TMP"

    echo "  ✓ $name — 3 bookmarks added"
    COUNT=$((COUNT + 1))
done

# Write final HTML
cat > "$OUTPUT" << HEADER
<!DOCTYPE NETSCAPE-Bookmark-file-1>
<meta HTTP-EQUIV="Content-Type" content="text/html; charset=UTF-8">
<title>Bookmarks</title>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="$TS">$CALLER_REPO</H3>
    <DL><p>
        <DT><H3 ADD_DATE="$TS">Admin</H3>
        <DL><p>
HEADER

cat "$ADMIN_TMP" >> "$OUTPUT"
cat >> "$OUTPUT" << MID
        </DL><p>
        <DT><H3 ADD_DATE="$TS">User</H3>
        <DL><p>
MID

cat "$USER_TMP" >> "$OUTPUT"
cat >> "$OUTPUT" << MID2
        </DL><p>
        <DT><H3 ADD_DATE="$TS">View</H3>
        <DL><p>
MID2

cat "$VIEW_TMP" >> "$OUTPUT"
cat >> "$OUTPUT" << 'FOOTER'
        </DL><p>
    </DL><p>
</DL><p>
FOOTER

# Cleanup temp files
rm -f "$ADMIN_TMP" "$USER_TMP" "$VIEW_TMP"

echo ""
echo "========================================"
echo "  Done: $COUNT instances, $SKIP skipped"
echo "  Output: $OUTPUT"
echo "========================================"
echo ""
echo "Import into browser:"
echo "  1. Download: scp user@server:$OUTPUT ~/Downloads/"
echo "  2. Browser → Bookmarks Manager → Import → $OUTPUT"
echo "  3. Delete from server: shred -u $OUTPUT"
