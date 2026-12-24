# Chrome Web Store listing — Crypt

Assets for the initial store submission. All screenshots use synthetic demo data.

## Listing fields

- **Name:** Crypt
- **Category:** Productivity
- **Languages:** 中文（简体）, English
- **Store icon:** `public/icons/icon-128.png` (128×128 PNG)
- **Homepage URL:** https://github.com/zce/crypt
- **Support URL:** https://github.com/zce/crypt/issues
- **Privacy policy URL:** https://github.com/zce/crypt/blob/main/docs/PRIVACY.md

### Short description (summary, ≤132 characters)

Chinese (52 chars):
> 本地优先的密码与 TOTP 验证码管理器：网页静默自动填充、实时验证码面板、多格式导入导出，零网络请求。

English (122 chars):
> Local-only password and TOTP autofill: silent page filling, live codes, multi-source import/export, zero network requests.

### Detailed description — 中文

Crypt 是一款本地优先、零网络的个人密码与 TOTP 验证码管理器，为 Chromium 与 Helium 浏览器设计。

主要功能：
• 本地保险库：账号信息仅保存在浏览器本机 IndexedDB，无需注册账号、服务器或云同步。
• 静默自动填充：按已保存 URL 的站点范围严格匹配；单个账号时静默填入用户名、密码和最新 TOTP 验证码，多个账号时使用浏览器原生候选列表，不注入自定义浮层，不自动提交表单。
• 实时验证码面板（Codes）：集中查看所有 TOTP 验证码、倒计时与剩余时间；同周期时显示统一的共享倒计时，支持复制后按常用频率排序以及手动按名称排序。
• 完整管理面板：站点/标签分组、搜索、批量选择与删除、多行 URL 编辑、账号编辑抽屉、本地 TOTP 二维码与离线二维码图片识别。
• 导入与导出：支持 Crypt 备份、Apple Passwords、Chrome / Edge 格式，导入前在本机预览；Crypt 备份可无损保存完整保险库。
• 中英文界面：默认跟随浏览器语言，也可在侧边栏手动切换。
• 隐私与安全：不发起任何网络请求，无遥测、无分析、无远程代码；仅申请 clipboardRead 权限，且只在你主动点击“读取剪贴板”时读取。数据以明文保存在本机 IndexedDB，请妥善保护设备，并保管好导出的明文备份文件。

### Detailed description — English

Crypt is a local-only password and TOTP authenticator manager for Chromium-based browsers, including Helium.

Highlights:
• Local vault: account data stays in your browser's IndexedDB. No account, server, or cloud sync required.
• Silent autofill: strict matching against saved URL host scopes. One matching account fills username, password, and a fresh TOTP code silently. Multiple matches use the browser's native suggestion list — no custom overlay and no automatic form submission.
• Live Codes panel: view every TOTP code with countdowns; accounts sharing a period get one shared countdown. Copying records local usage to order frequently used codes first, with a manual Name sort option.
• Full manager: site/tag grouping, search, bulk selection/delete, multi-URL editing, account editor drawer, local TOTP QR codes, and offline QR-image decoding.
• Import and export: Crypt backup, Apple Passwords, and Chrome / Edge formats, with a local preview before import. Crypt backup preserves the full vault losslessly.
• Bilingual UI: follows the browser language by default and can be switched manually from the sidebar.
• Privacy and security: zero network requests, no telemetry, no analytics, and no remote code. The only API permission is clipboardRead, used solely when you explicitly click “Read clipboard”. Data is stored in plaintext in local IndexedDB; protect your device and keep exported plaintext backups safe.

## Screenshots (1280×800, 24-bit RGB PNG)

Chinese:
- `store/screenshots/zh-01-accounts.png` — 所有账号 / account list
- `store/screenshots/zh-02-codes.png` — 实时验证码 / Codes panel
- `store/screenshots/zh-03-editor.png` — 账号编辑与 TOTP / editor

English:
- `store/screenshots/en-01-accounts.png` — All accounts
- `store/screenshots/en-02-codes.png` — Codes panel
- `store/screenshots/en-03-editor.png` — account editor with TOTP

Promo tiles (global, 24-bit RGB PNG):
- `store/promo/promo-440x280.png` — small promo tile (440×280)
- `store/promo/promo-1400x560.png` — marquee promo tile (1400×560)

Screenshots and promo tiles use synthetic accounts, passwords, and TOTP secrets only.

## Privacy practices (dashboard answers)

- **Single purpose:** Local password and TOTP vault management with autofill on matching websites.
- **Data categories disclosed (local-only handling):** Personally identifiable information (usernames, email addresses, notes) and Authentication information (passwords, TOTP secrets). Data is stored only in local IndexedDB on the user's device, never transmitted, sold, or shared. No analytics, telemetry, ads, or remote code.
- **Required certifications:** do not sell/transfer data outside approved uses; do not use/transfer data for unrelated purposes; do not use/transfer data for creditworthiness or lending.
- **Remote code:** No. All scripts, styles, icons, locale files, jsQR, and Public Suffix List data are bundled.
- **Permission justification — clipboardRead:** Used only when the user explicitly clicks “读取剪贴板 / Read clipboard” in the TOTP editor to read a copied QR-code image or otpauth:// link. Never read automatically.
- **Host access / content script justification:** The content script runs on http/https pages and frames to detect login and OTP forms and fill credentials matching saved account URLs. Processing is local; no page data is transmitted.
- **Data storage disclosure:** Vault data is stored in plaintext in browser-local IndexedDB; users are warned in the UI and docs and can export/clear it locally.
- **Privacy policy:** `docs/PRIVACY.md` (public URL above).
