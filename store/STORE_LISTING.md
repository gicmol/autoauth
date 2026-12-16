# Chrome Web Store — що куди вставляти

Файл для завантаження: `autoauth-<версія>.zip` (manifest.json у корені архіву).

---

## 1. Store listing

**Name** (береться з маніфесту автоматично, локалізовано):
AutoAuth — 2FA Authenticator

**Summary / short description** (з маніфесту, ≤132 символи):
2FA codes (TOTP/HOTP) in your browser: add by key or QR (screen, camera, image), autofill code fields.

**Category:** Productivity → Tools
**Language:** English (інші 15 мов підтягнуться з `_locales`)

**Detailed description** (англійська, вставити як є):

```
AutoAuth is a two-factor authentication (2FA) app that lives in your browser toolbar — and fills the code for you.

ADD ACCOUNTS IN SECONDS
• Scan a QR code right on the page: just select it with the mouse
• Show the QR from your phone to the webcam (burst mode for shaky hands)
• Paste a screenshot or an otpauth:// link
• Type the setup key the site shows under the QR (“Can’t scan it?”)
• Import Google Authenticator “Transfer accounts” QR codes and authenticator.cc / .json / .txt backups

FILLS THE CODE FOR YOU
• Detects one-time-code fields, including split 6-box inputs
• Works only where you allow it: link a field once and grant access to that one site — next time the code is inserted automatically
• Several accounts on one site? AutoAuth picks the one you signed in with
• Right-click any field to insert a code or link it; Alt+Shift+O fills the focused field

SUPPORTS
TOTP, HOTP, Steam Guard, Blizzard / Battle.net, SHA-1/256/512, 6–8 digits, custom periods.

PRIVATE AND YOURS
• Everything stays in your browser — no servers, no analytics, no tracking
• Optional password: keys encrypted with AES-256-GCM
• Optional encrypted sync through your browser’s Google account
• Show the secret key and QR any time to move an account to another app
• Export to .json or otpauth links

NICE TOUCHES
• Light/dark theme and accent colour from your system, Material You meets macOS design
• Search with “/”, drag to reorder, click to copy
• 16 languages, open source

Always keep a backup of your secrets in a safe place.
```

**Graphic assets** (папка `store/`):
- Icon 128×128 — `icons/128.png` (вже в маніфесті)
- Screenshots 1280×800 — `1_codes.png`, `2_add.png`, `3_autofill.png`, `4_link.png`, `5_private.png`
- Small promo tile 440×280 — `promo_small_440x280.png`
- Marquee 1400×560 — `marquee_1400x560.png`

**Homepage URL:** https://github.com/gicmol/autoauth
**Support URL:** https://github.com/gicmol/autoauth/issues

---

## 2. Privacy practices

**Single purpose:**
```
AutoAuth generates two-factor authentication (TOTP/HOTP) codes and inserts them into one-time-code fields on websites.
```

**Permission justifications:**

| Permission | Justification (вставити) |
|---|---|
| activeTab | Used only after an explicit user action (toolbar popup, right-click menu or keyboard shortcut) to scan a QR code on the current page or insert a 2FA code into the current page. |
| storage | Stores the user's 2FA accounts (optionally encrypted), settings and linked sites locally; optional sync uses chrome.storage.sync. |
| scripting | Injects the extension's own script into the current tab after a user action (with activeTab), and registers it for the sites the user explicitly allowed for autofill. |
| contextMenus | Adds right-click items: "Insert 2FA code into this field", "Link this field to a 2FA account" and "Scan QR code on this page". |
| clipboardWrite | Copies a 2FA code, secret key or otpauth link to the clipboard when the user clicks Copy. |
| Optional host permissions (https://*/*, http://*/*) | Not granted at install. Requested at runtime for one specific site only when the user links a sign-in field on that site, so that the code can be inserted automatically there. The user can revoke it by unlinking the site. |

**Remote code:** No, I am not using remote code. (Усі скрипти в пакеті: jsQR і qrcode-generator вбудовані.)

**Data usage** (поставити галочки):
- ☑ Authentication information — 2FA secrets stored locally in the browser
- ☑ Personally identifiable information — the sign-in username is kept in session memory for up to 30 minutes, only locally
- Решту не відмічати.

Три підтвердження внизу — відмітити всі:
- I do not sell or transfer user data to third parties, outside of the approved use cases
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** https://github.com/gicmol/autoauth/blob/main/PRIVACY.md

---

## 3. Distribution
- Visibility: Public
- Regions: All regions
- Pricing: Free

## 4. Акаунт розробника (тільки ви)
1. https://chrome.google.com/webstore/devconsole → увійти Google-акаунтом з увімкненою 2FA → сплатити $5.
2. Підтвердити контактну пошту.
3. Trader / Non-trader (ЄС, DSA): безкоштовний open-source без монетизації — **Non-trader**.
4. New item → завантажити zip → заповнити вкладки за цим файлом → Submit for review.
