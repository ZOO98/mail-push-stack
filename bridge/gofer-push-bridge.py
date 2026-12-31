#!/usr/bin/env python3
"""
Gofer Read-Only SQLite WAL CDC -> ntfy (+ optional WeCom/Feishu Webhook) Push Bridge

Highlights:
- Opens Gofer's SQLite database strictly in read-only mode (`mode=ro`) to avoid write locks.
- Stat-driven mtime/size check on DB + WAL files (~0% CPU when idle).
- Anti-storm protection: ignores historical emails older than MAX_AGE_MINUTES during
  initial account imports, and collapses bursts (>5 messages) into a single summary push.
- Zero duplicated mailbox credentials: automatically covers every IMAP/JMAP/Gmail/Outlook
  account added inside Gofer.
"""
import datetime
import json
import os
import signal
import sqlite3
import time
import urllib.request

DB_PATH = os.environ.get("GOFER_DB", "/var/lib/gofer/data/gofer.db")
STATE_FILE = os.environ.get("STATE_FILE", "/var/lib/gofer-push/state.json")
NTFY_URL = os.environ.get("NTFY_URL", "http://127.0.0.1:8095").rstrip("/")
NTFY_TOPIC = os.environ.get("NTFY_TOPIC", "mail")
NTFY_TOKEN = os.environ.get("NTFY_TOKEN", "")
MAIL_WEB_URL = os.environ.get("MAIL_WEB_URL", "https://mail.example.com")
MAX_AGE_MINUTES = int(os.environ.get("MAX_AGE_MINUTES", "30"))
POLL_INTERVAL = float(os.environ.get("POLL_INTERVAL_SEC", "2"))
BURST_THRESHOLD = int(os.environ.get("BURST_THRESHOLD", "5"))
EXTRA_WEBHOOK_URL = os.environ.get("EXTRA_WEBHOOK_URL", "").strip()

RUNNING = True


def handle_signal(signum, frame):
    global RUNNING
    RUNNING = False


signal.signal(signal.SIGTERM, handle_signal)
signal.signal(signal.SIGINT, handle_signal)


def load_state():
    try:
        with open(STATE_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def save_state(state):
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f)
    os.replace(tmp, STATE_FILE)


def parse_dt(raw):
    if not raw:
        return None
    s = str(raw).strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return dt
    except Exception:
        return None


def db_fingerprint():
    fp = []
    for path in (DB_PATH, DB_PATH + "-wal"):
        try:
            st = os.stat(path)
            fp.append((st.st_mtime_ns, st.st_size))
        except FileNotFoundError:
            fp.append((0, 0))
    return tuple(fp)


def query_max_id():
    con = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True, timeout=3.0)
    try:
        row = con.execute("SELECT COALESCE(MAX(id), 0) FROM messages").fetchone()
        return int(row[0] if row else 0)
    finally:
        con.close()


def query_new_inbox_messages(last_id):
    con = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True, timeout=3.0)
    try:
        sql = """
        SELECT
          m.id,
          a.email_address,
          COALESCE(NULLIF(a.display_name, ''), a.email_address) AS account_label,
          COALESCE(NULLIF(m.from_name, ''), m.from_email, 'Unknown') AS sender,
          COALESCE(NULLIF(m.subject, ''), '(No Subject)') AS subject,
          COALESCE(NULLIF(m.preview_text, ''), NULLIF(m.snippet, ''), '') AS preview,
          COALESCE(m.date_received, m.date_sent, m.created_at) AS msg_time
        FROM messages m
        JOIN message_folder_state s ON s.message_id = m.id
        JOIN folders f ON f.id = s.folder_id
        JOIN accounts a ON a.id = m.account_id
        WHERE m.id > ?
          AND s.is_read = 0
          AND s.is_draft = 0
          AND s.is_deleted = 0
          AND s.is_archived = 0
          AND s.deleted_at IS NULL
          AND (LOWER(COALESCE(f.role, '')) = 'inbox' OR LOWER(f.name) = 'inbox')
        GROUP BY m.id
        ORDER BY m.id ASC
        LIMIT 50
        """
        return con.execute(sql, (last_id,)).fetchall()
    finally:
        con.close()


def push_ntfy(title, body):
    payload = {
        "topic": NTFY_TOPIC,
        "title": title[:120],
        "message": body[:500],
        "tags": ["envelope"],
        "priority": 4,
        "click": MAIL_WEB_URL,
    }
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(NTFY_URL, data=data, method="POST")
    req.add_header("Content-Type", "application/json; charset=utf-8")
    if NTFY_TOKEN:
        req.add_header("Authorization", f"Bearer {NTFY_TOKEN}")
    with urllib.request.urlopen(req, timeout=8) as resp:
        return resp.status


def push_extra_webhook(title, body):
    if not EXTRA_WEBHOOK_URL:
        return
    if "feishu" in EXTRA_WEBHOOK_URL or "larksuite" in EXTRA_WEBHOOK_URL:
        payload = {"msg_type": "text", "content": {"text": f"{title}\n{body}\n{MAIL_WEB_URL}"}}
    else:
        payload = {"msgtype": "text", "text": {"content": f"{title}\n{body}\n{MAIL_WEB_URL}"}}
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(EXTRA_WEBHOOK_URL, data=data, method="POST")
    req.add_header("Content-Type", "application/json; charset=utf-8")
    try:
        urllib.request.urlopen(req, timeout=8).read()
    except Exception as e:
        print(f"extra webhook error: {e}", flush=True)


def main():
    while RUNNING and not os.path.exists(DB_PATH):
        time.sleep(2)
    if not RUNNING:
        return

    state = load_state()
    if "last_id" not in state:
        state["last_id"] = query_max_id()
        save_state(state)
        print(f"Initialized watermark last_id={state['last_id']}", flush=True)

    last_fp = None
    while RUNNING:
        try:
            fp = db_fingerprint()
            if fp != last_fp:
                last_fp = fp
                last_id = int(state.get("last_id", 0))
                max_id = query_max_id()
                if max_id > last_id:
                    rows = query_new_inbox_messages(last_id)
                    now = datetime.datetime.now(datetime.timezone.utc)
                    fresh = []
                    for row in rows:
                        msg_id, email_addr, acct_label, sender, subject, preview, msg_time = row
                        dt = parse_dt(msg_time)
                        if dt is None or (now - dt).total_seconds() <= MAX_AGE_MINUTES * 60:
                            fresh.append(row)
                    if len(fresh) > BURST_THRESHOLD:
                        latest = fresh[-1]
                        title = f"收到 {len(fresh)} 封新邮件"
                        body = f"最新 [{latest[2]}] {latest[3]}: {latest[4]}"
                        push_ntfy(title, body)
                        push_extra_webhook(title, body)
                    else:
                        for _, email_addr, acct_label, sender, subject, preview, _ in fresh:
                            title = f"[{acct_label}] {sender}"
                            snippet = preview.strip().replace("\n", " ")[:160]
                            body = f"{subject}\n{snippet}" if snippet else subject
                            push_ntfy(title, body)
                            push_extra_webhook(title, body)
                    state["last_id"] = max_id
                    save_state(state)
        except Exception as e:
            print(f"bridge loop error: {e}", flush=True)
        time.sleep(POLL_INTERVAL)


if __name__ == "__main__":
    main()
