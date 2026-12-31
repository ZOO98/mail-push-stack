#!/usr/bin/env bash
# Safe, SHA-256 verified auto-updater for Gofer + ntfy + mail-push-stack bridge
# Features:
#   1. Pulls latest bridge/script updates from this Git repo (fast-forward only).
#   2. Checks upstream GitHub Releases for Gofer and ntfy.
#   3. Verifies official SHA-256 checksums before touching live binaries.
#   4. Creates a consistent SQLite hot backup of Gofer DB before upgrading Gofer.
#   5. Performs live health checks after restart and rolls back automatically on failure.
#   6. Sends concise push notifications via local ntfy (using /etc/gofer/push-bridge.env).

set -euo pipefail

DRY_RUN=false
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=true
fi

STACK_DIR="${STACK_DIR:-/opt/mail-push-stack}"
GOFER_BIN="${GOFER_BIN:-/opt/gofer/gofer}"
GOFER_DB="${GOFER_DB:-/var/lib/gofer/data/gofer.db}"
GOFER_BACKUP_DIR="${GOFER_BACKUP_DIR:-/var/lib/gofer/backups}"
NTFY_BIN="${NTFY_BIN:-/opt/ntfy/ntfy}"
BRIDGE_ENV="${BRIDGE_ENV:-/etc/gofer/push-bridge.env}"
GOFER_ENV="${GOFER_ENV:-/etc/gofer/gofer.env}"
STATE_DIR="${STATE_DIR:-/var/lib/mail-push-autoupdate}"

mkdir -p "$STATE_DIR"

# Load local ntfy notify settings (never echoed)
NTFY_URL="http://127.0.0.1:8095"
NTFY_TOPIC=""
NTFY_TOKEN=""
MAIL_WEB_URL=""
if [[ -f "$BRIDGE_ENV" ]]; then
  # shellcheck disable=SC1090
  source "$BRIDGE_ENV"
fi

GOFER_BASE_HOST="mail.example.com"
if [[ -f "$GOFER_ENV" ]]; then
  BASE_URL_VAL="$(grep -E '^GOFER_BASE_URL=' "$GOFER_ENV" | head -n1 | cut -d= -f2- || true)"
  if [[ -n "$BASE_URL_VAL" ]]; then
    GOFER_BASE_HOST="$(echo "$BASE_URL_VAL" | sed -E 's|^https?://||; s|/.*$||')"
  fi
fi

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64)  GOFER_ARCH="amd64"; NTFY_ARCH="amd64" ;;
  aarch64|arm64) GOFER_ARCH="arm64"; NTFY_ARCH="arm64" ;;
  *) echo "[ERR] Unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

log() { echo "[$(date -u +'%Y-%m-%dT%H:%M:%SZ')] $*"; }

notify() {
  local title="$1"
  local msg="$2"
  local prio="${3:-3}"
  if [[ -z "$NTFY_TOPIC" ]] || [[ "$DRY_RUN" == "true" ]]; then
    return 0
  fi
  python3 - "$NTFY_URL" "$NTFY_TOPIC" "$NTFY_TOKEN" "$title" "$msg" "$prio" "$MAIL_WEB_URL" <<'PY' || true
import json, sys, urllib.request
url, topic, token, title, msg, prio, click = sys.argv[1:8]
payload = {
    "topic": topic,
    "title": title[:120],
    "message": msg[:500],
    "priority": int(prio),
    "tags": ["arrows_counterclockwise"],
}
if click:
    payload["click"] = click
req = urllib.request.Request(url.rstrip("/"), data=json.dumps(payload).encode("utf-8"), method="POST")
req.add_header("Content-Type", "application/json; charset=utf-8")
if token:
    req.add_header("Authorization", f"Bearer {token}")
urllib.request.urlopen(req, timeout=8).read()
PY
}

get_latest_tag() {
  local repo="$1"
  curl -fsSL --retry 3 -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/${repo}/releases/latest" \
    | python3 -c "import json,sys; print(json.load(sys.stdin)['tag_name'])"
}

check_gofer_health() {
  local code
  for _ in 1 2 3 4 5; do
    code="$(curl -s -o /dev/null -w '%{http_code}' -H "Host: ${GOFER_BASE_HOST}" -H "X-Forwarded-Proto: https" http://127.0.0.1:8090/ || echo 000)"
    if [[ "$code" == "200" || "$code" == "302" || "$code" == "303" ]]; then
      return 0
    fi
    sleep 2
  done
  return 1
}

check_ntfy_health() {
  for _ in 1 2 3 4 5; do
    if curl -fsS http://127.0.0.1:8095/v1/health | grep -q '"healthy":true'; then
      return 0
    fi
    sleep 2
  done
  return 1
}

backup_gofer_db() {
  if [[ ! -f "$GOFER_DB" ]]; then
    return 0
  fi
  mkdir -p "$GOFER_BACKUP_DIR"
  local ts dst
  ts="$(date -u +'%Y%m%d-%H%M%S')"
  dst="${GOFER_BACKUP_DIR}/gofer-${ts}.db"
  python3 - "$GOFER_DB" "$dst" <<'PY'
import sqlite3, sys
src, dst = sys.argv[1], sys.argv[2]
s = sqlite3.connect(f"file:{src}?mode=ro", uri=True, timeout=10.0)
d = sqlite3.connect(dst)
with d:
    s.backup(d)
d.close()
s.close()
PY
  chown gofer:gofer "$dst" 2>/dev/null || true
  chmod 600 "$dst"
  # Keep only latest 5 backups
  ls -1t "${GOFER_BACKUP_DIR}"/gofer-*.db 2>/dev/null | tail -n +6 | xargs -r rm -f
  log "Created SQLite hot backup: $dst"
}

update_stack_repo() {
  if [[ ! -d "${STACK_DIR}/.git" ]]; then
    log "Stack repo not found at ${STACK_DIR}, skipping self-update."
    return 0
  fi
  local before after
  before="$(git -C "$STACK_DIR" rev-parse --short HEAD)"
  git -C "$STACK_DIR" fetch --quiet origin main
  after="$(git -C "$STACK_DIR" rev-parse --short origin/main)"
  if [[ "$before" == "$after" ]]; then
    log "mail-push-stack up to date (${before})."
    return 0
  fi
  log "mail-push-stack update available: ${before} -> ${after}"
  if [[ "$DRY_RUN" == "true" ]]; then
    return 0
  fi
  git -C "$STACK_DIR" pull --ff-only origin main
  chmod +x "${STACK_DIR}/bridge/gofer-push-bridge.py" "${STACK_DIR}/scripts/"*.sh 2>/dev/null || true
  systemctl restart gofer-push-bridge.service
  sleep 2
  if systemctl is-active --quiet gofer-push-bridge.service; then
    log "Updated mail-push-stack (${before} -> ${after}) and restarted gofer-push-bridge."
    notify "Mail Stack Updated" "Bridge repo updated: ${before} -> ${after}" 3
  else
    log "[WARN] gofer-push-bridge failed after repo update; rolling back to ${before}"
    git -C "$STACK_DIR" reset --hard "$before"
    systemctl restart gofer-push-bridge.service || true
    notify "Mail Stack Rollback" "Bridge failed after ${after}; rolled back to ${before}." 4
  fi
}

update_gofer() {
  local cur latest
  cur="$(cat "${STATE_DIR}/gofer.version" 2>/dev/null || true)"
  if [[ -z "$cur" ]] && [[ -x "$GOFER_BIN" ]]; then
    cur="$("$GOFER_BIN" --version 2>/dev/null | grep -oE 'v[0-9]+\.[0-9]+\.[0-9]+' | head -n1 || echo "unknown")"
  fi
  latest="$(get_latest_tag "cristianadrielbraun/gofer")"
  log "Gofer current=${cur:-unknown} latest=${latest}"
  if [[ "$cur" == "$latest" ]]; then
    return 0
  fi
  if [[ "$DRY_RUN" == "true" ]]; then
    log "[DRY-RUN] Would upgrade Gofer ${cur} -> ${latest}"
    return 0
  fi

  local tmpdir asset url csum_url expected actual new_bin
  tmpdir="$(mktemp -d)"
  trap 'rm -rf "$tmpdir"' RETURN

  asset="gofer-${latest}-linux-${GOFER_ARCH}.tar.gz"
  url="https://github.com/cristianadrielbraun/gofer/releases/download/${latest}/${asset}"
  csum_url="https://github.com/cristianadrielbraun/gofer/releases/download/${latest}/checksums.txt"

  log "Downloading Gofer ${latest} and checksums..."
  curl -fsSL --retry 3 -o "${tmpdir}/${asset}" "$url"
  curl -fsSL --retry 3 -o "${tmpdir}/checksums.txt" "$csum_url"

  expected="$(grep -E "  ${asset}$" "${tmpdir}/checksums.txt" | awk '{print $1}')"
  actual="$(sha256sum "${tmpdir}/${asset}" | awk '{print $1}')"
  if [[ -z "$expected" || "$expected" != "$actual" ]]; then
    log "[ERR] Gofer SHA-256 mismatch! expected=${expected} actual=${actual}"
    notify "Gofer Update Aborted" "SHA-256 verification failed for ${latest}." 4
    return 1
  fi
  log "Gofer SHA-256 verified (${actual:0:12}...)"

  tar -xzf "${tmpdir}/${asset}" -C "$tmpdir"
  new_bin="$(find "$tmpdir" -maxdepth 2 -type f -name gofer | head -n1)"
  [[ -n "$new_bin" ]] || { log "[ERR] gofer binary not found in archive"; return 1; }

  backup_gofer_db
  cp -a "$GOFER_BIN" "${GOFER_BIN}.bak"
  install -m 0755 "$new_bin" "${GOFER_BIN}.new"
  mv -f "${GOFER_BIN}.new" "$GOFER_BIN"

  systemctl restart gofer.service
  if check_gofer_health; then
    echo "$latest" > "${STATE_DIR}/gofer.version"
    rm -f "${GOFER_BIN}.bak"
    log "Gofer upgraded successfully: ${cur} -> ${latest}"
    notify "Gofer Upgraded" "Successfully upgraded to ${latest} (SHA-256 verified)." 3
  else
    log "[ERR] Gofer health check failed after ${latest}; rolling back!"
    mv -f "${GOFER_BIN}.bak" "$GOFER_BIN"
    systemctl restart gofer.service || true
    notify "Gofer Rollback" "Health check failed on ${latest}; rolled back to ${cur}." 5
    return 1
  fi
}

update_ntfy() {
  local cur latest ver_no_v
  cur="$("$NTFY_BIN" --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n1 || echo "unknown")"
  [[ "$cur" != "unknown" ]] && cur="v${cur}"
  latest="$(get_latest_tag "binwiederhier/ntfy")"
  log "ntfy current=${cur} latest=${latest}"
  if [[ "$cur" == "$latest" ]]; then
    return 0
  fi
  if [[ "$DRY_RUN" == "true" ]]; then
    log "[DRY-RUN] Would upgrade ntfy ${cur} -> ${latest}"
    return 0
  fi

  local tmpdir asset url csum_url expected actual new_bin
  tmpdir="$(mktemp -d)"
  trap 'rm -rf "$tmpdir"' RETURN

  ver_no_v="${latest#v}"
  asset="ntfy_${ver_no_v}_linux_${NTFY_ARCH}.tar.gz"
  url="https://github.com/binwiederhier/ntfy/releases/download/${latest}/${asset}"
  csum_url="https://github.com/binwiederhier/ntfy/releases/download/${latest}/checksums.txt"

  log "Downloading ntfy ${latest} and checksums..."
  curl -fsSL --retry 3 -o "${tmpdir}/${asset}" "$url"
  curl -fsSL --retry 3 -o "${tmpdir}/checksums.txt" "$csum_url"

  expected="$(grep -E "  ${asset}$" "${tmpdir}/checksums.txt" | awk '{print $1}')"
  actual="$(sha256sum "${tmpdir}/${asset}" | awk '{print $1}')"
  if [[ -z "$expected" || "$expected" != "$actual" ]]; then
    log "[ERR] ntfy SHA-256 mismatch! expected=${expected} actual=${actual}"
    notify "ntfy Update Aborted" "SHA-256 verification failed for ${latest}." 4
    return 1
  fi
  log "ntfy SHA-256 verified (${actual:0:12}...)"

  tar -xzf "${tmpdir}/${asset}" -C "$tmpdir"
  new_bin="$(find "$tmpdir" -maxdepth 2 -type f -name ntfy | head -n1)"
  [[ -n "$new_bin" ]] || { log "[ERR] ntfy binary not found in archive"; return 1; }

  cp -a "$NTFY_BIN" "${NTFY_BIN}.bak"
  install -m 0755 "$new_bin" "${NTFY_BIN}.new"
  mv -f "${NTFY_BIN}.new" "$NTFY_BIN"

  systemctl restart ntfy.service
  if check_ntfy_health; then
    echo "$latest" > "${STATE_DIR}/ntfy.version"
    rm -f "${NTFY_BIN}.bak"
    log "ntfy upgraded successfully: ${cur} -> ${latest}"
    notify "ntfy Upgraded" "Successfully upgraded to ${latest} (SHA-256 verified)." 3
  else
    log "[ERR] ntfy health check failed after ${latest}; rolling back!"
    mv -f "${NTFY_BIN}.bak" "$NTFY_BIN"
    systemctl restart ntfy.service || true
    notify "ntfy Rollback" "Health check failed on ${latest}; rolled back to ${cur}." 5
    return 1
  fi
}

log "=== mail-push-stack auto-update run (dry_run=${DRY_RUN}) ==="
update_stack_repo
update_gofer
update_ntfy
log "=== Done ==="
