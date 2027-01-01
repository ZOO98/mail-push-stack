# mail-push-stack

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

面向低内存 VPS（< 1 GB 内存）的**极轻量、零 Docker 自建统一聚合邮箱与免代理手机推送栈**（全中文配置与推送）。

## 核心架构

采用「邮件数据面 + 只读 SQLite WAL CDC 事件捕获 + 独立推送信令面」三层解耦：

```text
[Gmail / Outlook / iCloud / QQ / 163 / 学校邮箱 / 任意 IMAP·JMAP]
              │  IMAP IDLE / Outlook Webhook / API
              ▼
   [Gofer (单 Go 二进制 + SQLite + HTMX)]  ──► 桌面 Chrome/Edge PWA 推送（关窗 0 内存）
              │  gofer.db-wal（只读 CDC 监听，空闲 ~0% CPU，不锁表）
              ▼
   [gofer-push-bridge.py]                  ──► 30 分钟防历史风暴 + 突发自动合并
              │  本机 HTTP + Bearer Token
              ├──► [ntfy (单 Go 二进制，默认 deny-all)] ──► 安卓免代理秒推
              └──► 可选：企业微信 / 飞书机器人双通道抄送
```

### 资源占用（零 Docker / 零 PostgreSQL / 零 Redis）
- `gofer.service`：约 **45–60 MB** 内存（systemd 硬限 `MemoryMax=280M`）
- `ntfy.service`：约 **25–35 MB** 内存（systemd 硬限 `MemoryMax=128M`）
- `gofer-push-bridge.service`：约 **13 MB** 内存（systemd 硬限 `MemoryMax=64M`）

## 目录结构

- `bridge/gofer-push-bridge.py`：只读 SQLite WAL CDC 推送桥，自动覆盖 Gofer 中新增的全部邮箱，无需重复配置任何邮箱密码或 OAuth。
- `scripts/auto-update.sh`：全自动安全更新器：
  - `git pull --ff-only` 自动同步本仓库桥接脚本并热重启（失败自动回滚）
  - 自动检查 [Gofer](https://github.com/cristianadrielbraun/gofer) 与 [ntfy](https://github.com/binwiederhier/ntfy) 官方最新 Release
  - 强制校验官方 **`checksums.txt` SHA-256**
  - 升级 Gofer 前自动对 SQLite 做一致性热备（保留最近 5 份）
  - 重启后执行真实健康检查，**异常自动回滚**，全程中文推送汇报到手机 `ntfy`
- `scripts/set-gofer-locale.py`：一键将 Gofer 用户界面锁定为原生简体中文（`zh-cn`，100% 完整 9,039 条词条）与北京时间。
- `scripts/set-gofer-password.py`：交互式零回显 Argon2id 改密工具，支持设置 8 位及以上个人密码，不破坏官方自动更新。
- `scripts/enable-https.sh`：Certbot Webroot + Nginx HTTPS（默认强制简体中文 `Accept-Language`）配置脚本。
- `systemd/` & `config/`：加固版 systemd 单元、每周自动更新定时器与脱敏配置模板。

## 常用维护命令

```bash
# 手动检查更新（演练模式，不做变更）
sudo /opt/mail-push-stack/scripts/auto-update.sh --dry-run

# 手动立即执行全套安全更新
sudo /opt/mail-push-stack/scripts/auto-update.sh

# 一键切换 Gofer 为简体中文 + 上海时区
sudo -u gofer python3 /opt/mail-push-stack/scripts/set-gofer-locale.py && sudo systemctl restart gofer.service

# 交互式修改 Gofer 登录密码（支持 8 位以上，输入不回显）
sudo -u gofer python3 /opt/mail-push-stack/scripts/set-gofer-password.py
```

## 开源协议

本仓库采用正版 **[MIT + No Capture License (MITNC-1.1)](https://github.com/the-shop/mitnc)**（`SPDX-License-Identifier: LicenseRef-MITNC-1.1`，原 MIT + No Claude 协议正式升级版）—— 详见 [LICENSE](./LICENSE)。所集成的上游独立组件（Gofer、ntfy 等）各自遵循其上游原始许可协议。
