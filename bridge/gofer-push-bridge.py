#!/usr/bin/env python3
"""
Gofer Real-Time Event-Driven Push Bridge (Linux inotify + SSE Presence Keeper -> ntfy)

Highlights:
- Linux kernel `inotify` (stdlib ctypes, zero extra deps): wakes up in <20ms the
  exact instant Gofer commits a new email to `gofer.db-wal` with ~0% idle CPU.
- Localhost SSE Presence Keeper (`GET /api/events`): holds one lightweight local
  SSE stream to Gofer so IMAP IDLE real-time watchers and fast Gmail History API
  polling stay active 24/7 even when all phone/desktop browsers are closed.
- Opens Gofer's SQLite database strictly in read-only mode (`mode=ro`) to avoid
  ever contending with Gofer write locks.
- Anti-storm protection: ignores historical emails older than MAX_AGE_MINUTES and
  collapses bursts (> BURST_THRESHOLD) into a single summary notification.
"""
import ctypes
import ctypes.util
import datetime
import http.client
import json
import os
import select
import signal
import sqlite3
import struct
import threading
import time
import urllib.parse
import urllib.request

DB_PATH = os.environ.get("GOFER_DB", "/var/lib/gofer/data/gofer.db")
STATE_FILE = os.environ.get("STATE_FILE", "/var/lib/gofer-push/state.json")
NTFY_URL = os.environ.get("NTFY_URL", "http://127.0.0.1:8095").rstrip("/")
NTFY_TOPIC = os.environ.get("NTFY_TOPIC", "mail")
NTFY_TOKEN = os.environ.get("NTFY_TOKEN", "")
MAIL_WEB_URL = os.environ.get("MAIL_WEB_URL", "https://mail.example.com")
MAX_AGE_MINUTES = int(os.environ.get("MAX_AGE_MINUTES", "30"))
POLL_INTERVAL = float(os.environ.get("POLL_INTERVAL_SEC", "15"))
BURST_THRESHOLD = int(os.environ.get("BURST_THRESHOLD", "5"))
EXTRA_WEBHOOK_URL = os.environ.get("EXTRA_WEBHOOK_URL", "").strip()

GOFER_SSE_URL = os.environ.get("GOFER_SSE_URL", "").strip()
GOFER_SESSION_TOKEN = os.environ.get("GOFER_SESSION_TOKEN", "").strip()

RUNNING = True
_WAKE_WRITE_FD = -1

# Linux inotify constants
IN_MODIFY = 0x00000002
IN_CLOSE_WRITE = 0x00000008
IN_MOVED_TO = 0x00000080
IN_CREATE = 0x00000100
IN_NONBLOCK = 0o0004000
IN_CLOEXEC = 0o2000000
_INOTIFY_EVENT_FMT = "iIII"
_INOTIFY_EVENT_SIZE = struct.calcsize(_INOTIFY_EVENT_FMT)


class LinuxInotifyWatcher:
    """Zero-dependency Linux kernel inotify watcher via libc."""

    def __init__(self, directory, filenames):
        self.fd = -1
        self.wd = -1
        self.filenames = set(filenames)
        try:
            libc_name = ctypes.util.find_library("c") or "libc.so.6"
            self._libc = ctypes.CDLL(libc_name, use_errno=True)
            fd = self._libc.inotify_init1(IN_NONBLOCK | IN_CLOEXEC)
            if fd < 0:
                return
            mask = IN_MODIFY | IN_CLOSE_WRITE | IN_MOVED_TO | IN_CREATE
            wd = self._libc.inotify_add_watch(fd, os.fsencode(directory), mask)
            if wd < 0:
                os.close(fd)
                return
            self.fd = fd
            self.wd = wd
        except Exception:
            self.close()

    @property
    def active(self):
        return self.fd >= 0

    def drain_matched(self):
        if self.fd < 0:
            return False
        matched = False
        while True:
            try:
                buf = os.read(self.fd, 4096)
            except BlockingIOError:
                break
            except OSError:
                break
            if not buf:
                break
            offset = 0
            n = len(buf)
            while offset + _INOTIFY_EVENT_SIZE <= n:
                _, _, _, name_len = struct.unpack_from(_INOTIFY_EVENT_FMT, buf, offset)
                offset += _INOTIFY_EVENT_SIZE
                name_bytes = buf[offset : offset + name_len].rstrip(b"\x00")
                offset += name_len
                if name_bytes:
                    try:
                        name = os.fsdecode(name_bytes)
                    except Exception:
                        name = ""
                    if name in self.filenames:
                        matched = True
        return matched

    def close(self):
        if self.fd >= 0:
            try:
                os.close(self.fd)
            except OSError:
                pass
            self.fd = -1
            self.wd = -1


class SSEPresenceKeeper(threading.Thread):
    """
    Holds one lightweight local SSE connection to Gofer (`GET /api/events`) so
    Gofer keeps IMAP IDLE watchers and fast Gmail History API polling alive 24/7
    even when all desktop/mobile browsers are closed.
    """

    def __init__(self, sse_url, session_token, wake_fd):
        super().__init__(daemon=True, name="gofer-sse-keeper")
        self.sse_url = sse_url
        self.session_token = session_token
        self.wake_fd = wake_fd

    def _nudge(self):
        try:
            os.write(self.wake_fd, b"1")
        except OSError:
            pass

    def run(self):
        parsed = urllib.parse.urlparse(self.sse_url)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        path = parsed.path or "/api/events"
        if parsed.query:
            path += "?" + parsed.query
        web_parsed = urllib.parse.urlparse(MAIL_WEB_URL)
        public_host = web_parsed.netloc or host
        public_proto = web_parsed.scheme or "https"
        public_origin = f"{public_proto}://{public_host}"

        backoff = 2.0
        connected_logged = False
        while RUNNING:
            conn = None
            try:
                if parsed.scheme == "https":
                    conn = http.client.HTTPSConnection(host, port, timeout=65)
                else:
                    conn = http.client.HTTPConnection(host, port, timeout=65)
                conn.request(
                    "GET",
                    path,
                    headers={
                        "Host": public_host,
                        "X-Forwarded-Host": public_host,
                        "X-Forwarded-Proto": public_proto,
                        "X-Forwarded-For": "127.0.0.1",
                        "Origin": public_origin,
                        "Referer": public_origin + "/",
                        "Sec-Fetch-Site": "same-origin",
                        "Accept": "text/event-stream",
                        "Cache-Control": "no-cache",
                        "Cookie": f"gofer_session={self.session_token}",
                        "User-Agent": "gofer-push-bridge/2.0",
                    },
                )
                resp = conn.getresponse()
                if resp.status != 200:
                    print(f"SSE presence keeper rejected (HTTP {resp.status}); retrying in {int(backoff)}s", flush=True)
                    resp.read()
                    conn.close()
                    conn = None
                    time.sleep(backoff)
                    backoff = min(backoff * 2, 30.0)
                    continue

                if not connected_logged:
                    print("SSE presence keeper connected (24x7 IMAP IDLE & fast Gmail poll active)", flush=True)
                    connected_logged = True
                backoff = 2.0

                while RUNNING:
                    line = resp.fp.readline()
                    if not line:
                        break
                    if line.startswith(b"event:") or line.startswith(b"data:"):
                        # Wake the WAL CDC check immediately on any mail/sync event
                        if b"mail" in line or b"sync" in line or b"inbox" in line or b"unread" in line:
                            self._nudge()
            except Exception as e:
                if RUNNING:
                    print(f"SSE presence keeper reconnecting ({type(e).__name__}) in {int(backoff)}s", flush=True)
                    connected_logged = False
                    time.sleep(backoff)
                    backoff = min(backoff * 2, 30.0)
            finally:
                if conn is not None:
                    try:
                        conn.close()
                    except Exception:
                        pass


def handle_signal(signum, frame):
    global RUNNING
    RUNNING = False
    if _WAKE_WRITE_FD >= 0:
        try:
            os.write(_WAKE_WRITE_FD, b"q")
        except OSError:
            pass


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
          COALESCE(NULLIF(m.from_name, ''), m.from_email, '未知发件人') AS sender,
          COALESCE(NULLIF(m.subject, ''), '(无主题)') AS subject,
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
    with urllib.request.urlopen(req, timeout=6) as resp:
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
        urllib.request.urlopen(req, timeout=6).read()
    except Exception as e:
        print(f"extra webhook error: {e}", flush=True)


def check_and_dispatch(state):
    last_id = int(state.get("last_id", 0))
    max_id = query_max_id()
    if max_id <= last_id:
        return 0
    rows = query_new_inbox_messages(last_id)
    now = datetime.datetime.now(datetime.timezone.utc)
    fresh = []
    for row in rows:
        _, _, _, _, _, _, msg_time = row
        dt = parse_dt(msg_time)
        if dt is None or (now - dt).total_seconds() <= MAX_AGE_MINUTES * 60:
            fresh.append(row)

    sent = 0
    if len(fresh) > BURST_THRESHOLD:
        latest = fresh[-1]
        title = f"收到 {len(fresh)} 封新邮件"
        body = f"最新 [{latest[2]}] {latest[3]}: {latest[4]}"
        push_ntfy(title, body)
        push_extra_webhook(title, body)
        sent = 1
    else:
        for _, _, acct_label, sender, subject, preview, _ in fresh:
            title = f"[{acct_label}] {sender}"
            snippet = preview.strip().replace("\n", " ")[:160]
            body = f"{subject}\n{snippet}" if snippet else subject
            push_ntfy(title, body)
            push_extra_webhook(title, body)
            sent += 1

    state["last_id"] = max_id
    save_state(state)
    if sent > 0:
        print(f"Dispatched {sent} push notification(s) (watermark={max_id})", flush=True)
    return sent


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

    global _WAKE_WRITE_FD
    wake_r, wake_w = os.pipe()
    _WAKE_WRITE_FD = wake_w
    os.set_blocking(wake_r, False)
    os.set_blocking(wake_w, False)

    db_dir = os.path.dirname(os.path.abspath(DB_PATH))
    db_base = os.path.basename(DB_PATH)
    watcher = LinuxInotifyWatcher(db_dir, (db_base, db_base + "-wal"))
    if watcher.active:
        print(f"Using Linux kernel inotify on {db_dir} (<20ms WAL wakeup)", flush=True)
    else:
        print(f"inotify unavailable; falling back to {POLL_INTERVAL}s stat poll", flush=True)

    if GOFER_SSE_URL and GOFER_SESSION_TOKEN:
        keeper = SSEPresenceKeeper(GOFER_SSE_URL, GOFER_SESSION_TOKEN, wake_w)
        keeper.start()

    last_fp = None
    try:
        while RUNNING:
            try:
                fp = db_fingerprint()
                if fp != last_fp:
                    last_fp = fp
                    check_and_dispatch(state)
            except Exception as e:
                print(f"bridge loop error: {e}", flush=True)

            if watcher.active:
                wait_sec = max(POLL_INTERVAL, 10.0)
                rlist, _, _ = select.select([watcher.fd, wake_r], [], [], wait_sec)
                if not RUNNING:
                    break
                if wake_r in rlist:
                    try:
                        while os.read(wake_r, 256):
                            pass
                    except BlockingIOError:
                        pass
                if watcher.fd in rlist:
                    watcher.drain_matched()
                    # Tiny 30ms coalesce window so multi-statement SQLite transactions settle
                    time.sleep(0.03)
                    watcher.drain_matched()
            else:
                time.sleep(POLL_INTERVAL)
    finally:
        watcher.close()
        for fd in (wake_r, wake_w):
            try:
                os.close(fd)
            except OSError:
                pass


if __name__ == "__main__":
    main()
