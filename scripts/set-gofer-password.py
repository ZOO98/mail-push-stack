#!/usr/bin/env python3
"""
Interactive 8+ character password setter for Gofer (Argon2id RFC 9106).

Why:
- Gofer enforces a 15-character minimum during web setup/password change,
  while password verification on login accepts any valid Argon2id PHC hash
  without re-checking the 15-character minimum.
- Updating `password_credentials` directly preserves official binary
  auto-updates (no source fork or recompilation required).

Security:
- Prompts interactively with no echo (getpass), never prints or logs passwords.
- Uses Gofer's exact Argon2id parameters: v=19, m=65536, t=3, p=4, 16B salt, 32B key.
- Revokes existing sessions and clears `must_change` atomically.
"""
import argparse
import datetime
import getpass
import os
import secrets
import sqlite3
import sys
import unicodedata

try:
    from argon2.low_level import Type, hash_secret, verify_secret
except ImportError:
    print(
        "[ERR] python3-argon2 is not installed. Run: sudo apt-get update && sudo apt-get install -y python3-argon2",
        file=sys.stderr,
    )
    sys.exit(1)

DEFAULT_DB = "/var/lib/gofer/data/gofer.db"
MIN_LEN = 8
MAX_LEN = 256


def normalize_password(value: str) -> str:
    prepared = unicodedata.normalize("NFC", value)
    if len(prepared) < MIN_LEN:
        raise ValueError(f"Password must be at least {MIN_LEN} characters.")
    if len(prepared) > MAX_LEN:
        raise ValueError(f"Password must be at most {MAX_LEN} characters.")
    for ch in prepared:
        if unicodedata.category(ch).startswith("C"):
            raise ValueError("Password contains invalid control characters.")
    return prepared


def hash_gofer_argon2id(password: str) -> str:
    normalized = normalize_password(password)
    salt = secrets.token_bytes(16)
    encoded = hash_secret(
        secret=normalized.encode("utf-8"),
        salt=salt,
        time_cost=3,
        memory_cost=65536,
        parallelism=4,
        hash_len=32,
        type=Type.ID,
        version=19,
    )
    phc = encoded.decode("ascii")
    if not verify_secret(encoded, normalized.encode("utf-8"), Type.ID):
        raise RuntimeError("Argon2id self-verification failed")
    return phc


def self_test() -> int:
    phc = hash_gofer_argon2id("TestPass8")
    parts = phc.split("$")
    assert len(parts) == 6 and parts[0] == "", f"Unexpected PHC parts: {len(parts)}"
    assert parts[1] == "argon2id", f"Unexpected alg: {parts[1]}"
    assert parts[2] == "v=19", f"Unexpected version: {parts[2]}"
    assert parts[3] == "m=65536,t=3,p=4", f"Unexpected params: {parts[3]}"
    assert len(phc) == 97, f"Unexpected PHC length: {len(phc)}"
    assert verify_secret(phc.encode("ascii"), b"TestPass8", Type.ID)
    print(f"[OK] Gofer Argon2id self-test passed (len={len(phc)}, prefix={phc[:30]}...)")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Set Gofer user password (8+ chars, Argon2id)")
    parser.add_argument("--db", default=DEFAULT_DB, help=f"Gofer SQLite DB path (default: {DEFAULT_DB})")
    parser.add_argument("--username", default="", help="Target Gofer username (defaults to sole user)")
    parser.add_argument("--self-test", action="store_true", help="Run Argon2id format self-test and exit")
    args = parser.parse_args()

    if args.self_test:
        return self_test()

    if not os.path.exists(args.db):
        print(f"[ERR] Database not found: {args.db}", file=sys.stderr)
        return 1

    con = sqlite3.connect(args.db, timeout=10.0)
    try:
        users = con.execute("SELECT id, username, name FROM users ORDER BY created_at ASC").fetchall()
        if not users:
            print("[ERR] No users found in Gofer database. Complete /setup first.", file=sys.stderr)
            return 1

        target = None
        if args.username:
            for u in users:
                if u[1].lower() == args.username.lower():
                    target = u
                    break
            if not target:
                print(f"[ERR] User not found: {args.username}", file=sys.stderr)
                return 1
        elif len(users) == 1:
            target = users[0]
        else:
            print("Available users:", ", ".join(u[1] for u in users), file=sys.stderr)
            print("[ERR] Multiple users exist; pass --username <name>.", file=sys.stderr)
            return 1

        user_id, username, display_name = target
        print(f"Target Gofer user: {username} ({display_name}, id={user_id})")
        pw1 = getpass.getpass(f"New password (min {MIN_LEN} chars, hidden): ")
        pw2 = getpass.getpass("Confirm new password (hidden): ")
        if pw1 != pw2:
            print("[ERR] Passwords do not match.", file=sys.stderr)
            return 1

        phc = hash_gofer_argon2id(pw1)
        now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f +0000 UTC")

        with con:
            cur = con.execute(
                "UPDATE password_credentials SET password_hash = ?, must_change = 0, changed_at = ?, reset_at = NULL WHERE user_id = ?",
                (phc, now, user_id),
            )
            if cur.rowcount == 0:
                con.execute(
                    "INSERT INTO password_credentials (user_id, password_hash, must_change, created_at, changed_at) VALUES (?, ?, 0, ?, ?)",
                    (user_id, phc, now, now),
                )
            con.execute("UPDATE users SET auth_version = auth_version + 1, updated_at = ? WHERE id = ?", (now, user_id))
            con.execute("DELETE FROM auth_throttle")

        print(f"[OK] Password updated for '{username}' ({len(pw1)} chars, Argon2id RFC 9106).")
        print("You can now sign in at your Gofer URL using the new password (existing sessions invalidated).")
        return 0
    except ValueError as e:
        print(f"[ERR] {e}", file=sys.stderr)
        return 1
    finally:
        con.close()


if __name__ == "__main__":
    sys.exit(main())
