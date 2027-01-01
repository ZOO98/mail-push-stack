#!/usr/bin/env python3
"""
Provision a dedicated localhost-only Gofer SSE presence-keeper session for
gofer-push-bridge.py and optionally tune Gofer's fallback sync_interval_minutes.

Security discipline:
- Generates a 32-byte CSPRNG session token in memory, stores ONLY its SHA-256
  hex digest in Gofer's `sessions` table, and writes the raw token strictly to
  the root-only env file (`/etc/gofer/push-bridge.env`, chmod 600).
- NEVER prints the raw token to stdout/stderr.
"""
import argparse
import datetime
import hashlib
import os
import secrets
import sqlite3
import sys
import uuid

DEFAULT_DB = "/var/lib/gofer/data/gofer.db"
DEFAULT_ENV = "/etc/gofer/push-bridge.env"
BRIDGE_UA = "gofer-push-bridge/2.0"


def format_go_utc(dt: datetime.datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S.000000000 +0000 UTC")


def upsert_env_vars(env_path: str, updates: dict) -> None:
    lines = []
    if os.path.exists(env_path):
        with open(env_path, "r", encoding="utf-8") as f:
            lines = f.read().splitlines()

    seen = set()
    new_lines = []
    for line in lines:
        stripped = line.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            key = stripped.split("=", 1)[0].strip()
            if key in updates:
                new_lines.append(f"{key}={updates[key]}")
                seen.add(key)
                continue
        new_lines.append(line)

    for key, val in updates.items():
        if key not in seen:
            new_lines.append(f"{key}={val}")

    tmp = env_path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write("\n".join(new_lines) + "\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, env_path)


def main() -> int:
    parser = argparse.ArgumentParser(description="为 gofer-push-bridge 配置本机 SSE 保活会话与同步周期")
    parser.add_argument("--db", default=DEFAULT_DB, help=f"Gofer SQLite 数据库路径（默认：{DEFAULT_DB}）")
    parser.add_argument("--env", default=DEFAULT_ENV, help=f"桥接环境变量文件（默认：{DEFAULT_ENV}）")
    parser.add_argument("--sse-url", default="http://127.0.0.1:8090/api/events", help="Gofer 本机 SSE 地址")
    parser.add_argument("--user-id", default="default", help="Gofer 用户 ID（默认：default）")
    parser.add_argument("--sync-interval", type=int, default=1, help="兜底定时同步周期（分钟，默认：1）")
    args = parser.parse_args()

    if not os.path.exists(args.db):
        print(f"[错误] 找不到数据库：{args.db}", file=sys.stderr)
        return 1

    con = sqlite3.connect(args.db, timeout=10.0)
    try:
        row = con.execute("SELECT auth_version FROM users WHERE id = ?", (args.user_id,)).fetchone()
        if not row:
            print(f"[错误] 找不到用户：{args.user_id}", file=sys.stderr)
            return 1
        auth_version = int(row[0] or 1)

        token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        session_id = str(uuid.uuid4())
        now = datetime.datetime.now(datetime.timezone.utc)
        expires = now + datetime.timedelta(days=3650)
        now_s = format_go_utc(now)
        exp_s = format_go_utc(expires)
        now_sql = now.strftime("%Y-%m-%d %H:%M:%S")

        with con:
            # Replace any prior bridge session so sessions table stays clean
            con.execute(
                "DELETE FROM sessions WHERE user_id = ? AND user_agent = ?",
                (args.user_id, BRIDGE_UA),
            )
            con.execute(
                """
                INSERT INTO sessions (
                    id, user_id, token_hash, auth_version, authentication_method,
                    assurance_level, user_agent, authenticated_at, last_used_at,
                    idle_expires_at, absolute_expires_at, step_up_at, step_up_method, created_at
                ) VALUES (?, ?, ?, ?, 'password', 'single_factor', ?, ?, ?, ?, ?, ?, 'password', ?)
                """,
                (
                    session_id,
                    args.user_id,
                    token_hash,
                    auth_version,
                    BRIDGE_UA,
                    now_s,
                    now_s,
                    exp_s,
                    exp_s,
                    now_s,
                    now_s,
                ),
            )

            if args.sync_interval >= 1:
                con.execute(
                    """
                    INSERT INTO app_settings (user_id, key, value, updated_at)
                    VALUES (?, 'sync_interval_minutes', ?, ?)
                    ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                    """,
                    (args.user_id, str(args.sync_interval), now_sql),
                )

        upsert_env_vars(
            args.env,
            {
                "GOFER_SSE_URL": args.sse_url,
                "GOFER_SESSION_TOKEN": token,
                "POLL_INTERVAL_SEC": "15",
            },
        )
        print(f"[完成] 已创建本机 SSE 保活会话 (session_id={session_id}, auth_version={auth_version})")
        print(f"[完成] 已将兜底同步周期设为 {args.sync_interval} 分钟，并安全写入 {args.env} (chmod 600)")
        return 0
    finally:
        con.close()


if __name__ == "__main__":
    sys.exit(main())
