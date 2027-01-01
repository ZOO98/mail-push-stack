#!/usr/bin/env python3
"""
将 Gofer 用户的界面语言与区域设置切换为简体中文（zh-cn）。
Gofer v0.30.0 原生内置 100% 完整的 9,039 条简体中文词条，
直接写入 ui_settings 后重启 gofer.service 即可全局生效，且不影响官方自动更新。
"""
import argparse
import datetime
import json
import os
import sqlite3
import sys

DEFAULT_DB = "/var/lib/gofer/data/gofer.db"


def main() -> int:
    parser = argparse.ArgumentParser(description="设置 Gofer 用户默认界面语言（默认 zh-cn 简体中文）")
    parser.add_argument("--db", default=DEFAULT_DB, help=f"Gofer SQLite 数据库路径（默认：{DEFAULT_DB}）")
    parser.add_argument("--lang", default="zh-cn", help="目标语言代码（默认：zh-cn）")
    parser.add_argument("--timezone", default="Asia/Shanghai", help="时区（默认：Asia/Shanghai）")
    parser.add_argument("--sender-display", default="name", choices=["name", "email", "both"], help="发件人显示模式（默认：name）")
    args = parser.parse_args()

    if not os.path.exists(args.db):
        print(f"[错误] 找不到数据库文件：{args.db}", file=sys.stderr)
        return 1

    con = sqlite3.connect(args.db, timeout=10.0)
    try:
        rows = con.execute("SELECT user_id, value FROM app_settings WHERE key = 'ui_settings'").fetchall()
        now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        updated = 0

        with con:
            if rows:
                for user_id, raw in rows:
                    cfg = json.loads(raw) if raw else {}
                    cfg["language"] = args.lang
                    cfg["timezone"] = args.timezone
                    cfg["sender_display"] = args.sender_display
                    cfg["translation_button_enabled"] = "true"
                    cfg["translation_target_language"] = "auto"
                    layout = cfg.get("mail_card_layout", "")
                    if "header:account,from,date" in layout:
                        cfg["mail_card_layout"] = layout.replace("header:account,from,date", "header:from,account,date")
                    con.execute(
                        "UPDATE app_settings SET value = ?, updated_at = ? WHERE user_id = ? AND key = 'ui_settings'",
                        (json.dumps(cfg, ensure_ascii=False, separators=(",", ":")), now, user_id),
                    )
                    updated += 1
            else:
                users = con.execute("SELECT id FROM users").fetchall()
                for (user_id,) in users:
                    cfg = {
                        "language": args.lang,
                        "timezone": args.timezone,
                        "sender_display": args.sender_display,
                        "translation_button_enabled": "true",
                        "translation_target_language": "auto",
                    }
                    con.execute(
                        "INSERT INTO app_settings (user_id, key, value, updated_at) VALUES (?, 'ui_settings', ?, ?)",
                        (user_id, json.dumps(cfg, ensure_ascii=False, separators=(",", ":")), now),
                    )
                    updated += 1

        print(f"[完成] 已将 {updated} 个 Gofer 用户的界面语言设为 {args.lang}（时区：{args.timezone}）。")
        print("请执行 sudo systemctl restart gofer.service 使内存缓存立即刷新。")
        return 0
    finally:
        con.close()


if __name__ == "__main__":
    sys.exit(main())
