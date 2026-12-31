# mail-push-stack

Ultra-lightweight, Docker-free self-hosted unified webmail & no-proxy mobile push stack designed for low-RAM VPS instances (< 1 GB RAM).

## Architecture

Decouples the **Mail Data Plane** from the **Push Signaling Plane** via a read-only SQLite WAL CDC bridge:

```text
[Gmail / Outlook / iCloud / IMAP / JMAP]
              │  IMAP IDLE / Outlook Webhooks / API
              ▼
   [Gofer (Go + SQLite + HTMX)]  ──► Desktop PWA Web Push (Chrome / Edge, 0 idle RAM)
              │  gofer.db-wal (read-only CDC, ~0% idle CPU)
              ▼
   [gofer-push-bridge.py]        ──► Anti-storm filter (30m freshness + burst summary)
              │  Local HTTP + Bearer Token
              ├──► [ntfy (Go single binary, deny-all auth)] ──► Android Push (no proxy/FCM needed)
              └──► Optional Feishu / WeCom Webhook fallback
```

### Footprint
- **Zero Docker, Zero PostgreSQL/Redis** — pure native `systemd` binaries with cgroup memory caps:
  - `gofer.service`: ~55 MB RAM (`MemoryMax=280M`)
  - `ntfy.service`: ~35 MB RAM (`MemoryMax=128M`)
  - `gofer-push-bridge.service`: ~13 MB RAM (`MemoryMax=64M`)

## Repository Layout

- `bridge/gofer-push-bridge.py`: Read-only SQLite WAL CDC watcher that forwards newly arrived unread Inbox messages to local `ntfy` (and optional Feishu/WeCom webhook) without duplicating mailbox credentials or OAuth setups.
- `scripts/auto-update.sh`: Automated updater with:
  - Fast-forward self-update of this repository (`git pull --ff-only`)
  - Upstream GitHub Release checks for [Gofer](https://github.com/cristianadrielbraun/gofer) and [ntfy](https://github.com/binwiederhier/ntfy)
  - Strict official **SHA-256 checksum** verification
  - Consistent **SQLite hot backup** (retains latest 5 snapshots) prior to upgrading Gofer
  - Live post-restart **health check + automatic rollback** on failure
  - Push notifications via `ntfy` on upgrade/rollback events
- `scripts/enable-https.sh`: Certbot webroot + Nginx HTTPS provisioning helper.
- `scripts/set-gofer-password.py`: Interactive no-echo Argon2id password setter allowing 8+ character personal passwords without forking Gofer or breaking automatic upstream updates.
- `systemd/`: Hardened `systemd` service & weekly timer units.
- `config/`: Sanitized configuration templates (no secrets committed).

## Quick Usage

### Run Auto-Update Check Manually
```bash
# Dry run (no changes applied)
sudo /opt/mail-push-stack/scripts/auto-update.sh --dry-run

# Live run (updates repo, Gofer, and ntfy if newer releases exist)
sudo /opt/mail-push-stack/scripts/auto-update.sh
```

### Enable Weekly Automatic Updates
```bash
sudo cp /opt/mail-push-stack/systemd/mail-push-autoupdate.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now mail-push-autoupdate.timer
```

## License

MIT
