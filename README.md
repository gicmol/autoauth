# AutoAuth — 2FA Authenticator with autofill (Chrome / Dia / any Chromium)

2FA codes (TOTP, HOTP, Steam Guard, Blizzard/Battle.net) in your browser, with QR scanning and OTP autofill.

## Install
1. Download/clone this repo.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, pick this folder.

## Features
- **Setup key** — like Google Authenticator: service, account, key, time/counter based; advanced: Steam, Battle.net, SHA256/512, 7–8 digits, period, HEX keys. Paste an `otpauth://` link.
- **QR from screen** — drag over the QR on any page (`⌥⇧Q`, or right-click → *Scan QR code on this page*; `Enter` = whole screen).
- **Camera** — show the QR on your phone; handles Google Authenticator *Transfer accounts* QR. Shaky hands → **Snapshot** (Space) captures a burst and decodes the sharpest frame.
- **Duplicates** — the same key is never added twice; if it comes with a different name, you are offered to rename the existing account.
- **Image / backup** — screenshot, `.json` (this extension or authenticator.cc), `.txt` with otpauth links; `⌘V` in the popup.
- **Per-site access** — no access to websites by default (activeTab); you grant access to a site only when you link a field there.
- **Autofill** — detects OTP fields incl. split 6-box inputs (MUI etc.). Pick an account → after a successful sign-in (the code field disappears or the page moves on) you are asked whether to link the field → next time it fills automatically. Unlink from the dropdown, the toast, or account settings. `⌥⇧O` fills the focused field.
- **Several accounts on one site** — the username/e-mail typed on the sign-in step is remembered for that tab (never the password, kept only in session memory), each link is stored as site + field + login, and the matching account is filled.
- **Secret export** — ⋯ → *Show secret key*: Base32, otpauth link and QR for moving to another app (password required if encrypted).
- **Security** — optional password (PBKDF2 + AES-256-GCM), lock; page scripts never see secrets.
- **Sync** via the browser's Google account (`chrome.storage.sync`), JSON/TXT export & import.
- Search with `/`, drag to reorder, light/dark & accent from the system.

## Privacy
Everything stays in your browser — see [PRIVACY.md](PRIVACY.md).

## Translations
UI strings live in `_locales/<lang>/messages.json` (source: `en`, 16 languages: en, uk, es, zh_CN, hi, ar, pt_BR, fr, de, ja, ko, id, tr, it, pl, el). The browser picks the language of its own UI.
Help translate on Crowdin — see `crowdin.yml`.

### How sync works
The Crowdin project is connected to this repo through Crowdin's GitHub integration (config: `crowdin.yml`). New strings in `_locales/en/messages.json` are picked up automatically; translations arrive as a pull request from the `l10n_main` branch.

---

## Українською
AutoAuth — розширення для кодів 2FA з QR-скануванням і автозаповненням. Встановлення: `chrome://extensions` → Developer mode → Load unpacked → ця папка. Мова інтерфейсу береться з мови браузера (українська або англійська; інші — через Crowdin).
