#!/bin/bash
# Shared package-cooldown machinery for deploy scripts (sourced, not run).
#
# Used by update.sh (frontend + server installs). Kept here so multi-instance
# and single-instance deploy paths share one implementation.
#
# Caller MUST define before calling:
#   LAST_PACKAGE_UPDATE_FILE         frontend stamp file (per instance)
#   LAST_PACKAGE_UPDATE_FILE_SERVER  server stamp file (per instance)
# Optional caller globals consulted by check_package_cooldown:
#   FORCE_UPDATE, FORCE_CRITICAL
# Cooldown lengths may be overridden by the caller BEFORE sourcing.

# Normal cooldown: 7 days between package updates
# Critical security patches: 2 days (use --force-critical flag)
: "${PACKAGE_COOLDOWN_NORMAL:=604800}"    # 7 days in seconds
: "${PACKAGE_COOLDOWN_CRITICAL:=172800}"  # 2 days in seconds

# Check if package cooldown has passed
# Returns 0 if cooldown passed, 1 if still in cooldown
# $1 = cooldown type (normal|critical), $2 = stamp file
# Frontend and server track cooldowns with SEPARATE stamp files: sharing one
# stamp meant the frontend install always recorded first and starved the
# server install in the same run.
check_package_cooldown() {
    local cooldown_type="${1:-normal}"
    local stamp_file="${2:-$LAST_PACKAGE_UPDATE_FILE}"
    local cooldown_seconds

    if [ "$cooldown_type" = "critical" ]; then
        cooldown_seconds=$PACKAGE_COOLDOWN_CRITICAL
    else
        cooldown_seconds=$PACKAGE_COOLDOWN_NORMAL
    fi

    if [ ! -f "$stamp_file" ]; then
        return 0  # Never updated — allow
    fi

    if [ "$FORCE_UPDATE" = true ]; then
        return 0  # Force override
    fi

    if [ "$FORCE_CRITICAL" = true ] && [ "$cooldown_type" = "critical" ]; then
        return 0  # Critical force override
    fi

    local last_update
    last_update=$(stat -c %Y "$stamp_file" 2>/dev/null || echo 0)
    local now
    now=$(date +%s)
    local diff=$((now - last_update))

    if [ "$diff" -ge "$cooldown_seconds" ]; then
        return 0  # Cooldown passed
    fi

    return 1  # Still in cooldown
}

# Record the timestamp of the last package update
# $1 = stamp file
record_package_update() {
    local stamp_file="${1:-$LAST_PACKAGE_UPDATE_FILE}"
    date +%s > "$stamp_file"
}

# Get human-readable time since last update
# $1 = stamp file
time_since_last_update() {
    local stamp_file="${1:-$LAST_PACKAGE_UPDATE_FILE}"
    if [ ! -f "$stamp_file" ]; then
        echo "never"
        return
    fi
    local last_update
    last_update=$(stat -c %Y "$stamp_file" 2>/dev/null || echo 0)
    local now
    now=$(date +%s)
    local diff=$((now - last_update))
    local days=$((diff / 86400))
    local hours=$(( (diff % 86400) / 3600 ))
    echo "${days}d ${hours}h ago"
}

# Scan lockfile for packages published within cooldown period
# Returns 0 if any package is too new, 1 if all packages are old enough
scan_lockfile_age() {
    local lockfile="$1"
    local cooldown_type="${2:-normal}"
    local cooldown_seconds

    if [ "$cooldown_type" = "critical" ]; then
        cooldown_seconds=$PACKAGE_COOLDOWN_CRITICAL
    else
        cooldown_seconds=$PACKAGE_COOLDOWN_NORMAL
    fi

    if [ ! -f "$lockfile" ]; then
        return 1  # No lockfile — nothing to scan
    fi

    # Extract package names and versions from lockfile
    local packages
    packages=$(grep -E '^\s+"(sha512|version|name)":' "$lockfile" | paste - - - | \
        sed -n 's/.*"name": "\([^"]*\)".*"version": "\([^"]*\)".*"sha512": "\([^"]*\)".*/\1@\3/p' | \
        sed 's/\/@.*//' | sort -u)

    if [ -z "$packages" ]; then
        return 1  # No packages found
    fi

    local new_packages=()

    for pkg in $packages; do
        # Skip empty lines
        [ -z "$pkg" ] && continue

        # Extract package name (format: name@sha512hash)
        local pkg_name
        pkg_name=$(echo "$pkg" | cut -d'@' -f1)

        # Query npm registry for publication date
        local pub_date
        pub_date=$(curl -s --max-time 5 "https://registry.npmjs.org/$pkg_name" | \
            grep -o '"time":{"[^"]*": "[^"]*"}' | \
            grep -o '"[^"]*": "[^"]*"' | tail -1 | \
            cut -d'"' -f4)

        if [ -z "$pub_date" ]; then
            continue  # Skip if we can't determine publication date
        fi

        # Convert publication date to epoch
        local pkg_epoch
        pkg_epoch=$(date -d "$pub_date" +%s 2>/dev/null || echo 0)
        local now
        now=$(date +%s)
        local diff=$((now - pkg_epoch))

        if [ "$diff" -lt "$cooldown_seconds" ] && [ "$diff" -gt 0 ]; then
            new_packages+=("$pkg_name ($pub_date)")
        fi
    done

    if [ ${#new_packages[@]} -gt 0 ]; then
        echo "  WARNING: The following packages were published within the cooldown period:"
        for pkg in "${new_packages[@]}"; do
            echo "    - $pkg"
        done
        echo "  Consider waiting before deploying to avoid supply chain attacks."
        return 0  # Found new packages
    fi

    return 1  # All packages old enough
}
