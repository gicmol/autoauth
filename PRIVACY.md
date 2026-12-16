# AutoAuth — Privacy Policy

_Last updated: 16 December 2026 (v1.5)_

AutoAuth is a browser extension that generates two-factor authentication (2FA) codes and can fill them into sign-in forms. It is built so that your data never leaves your browser.

## What the extension stores
- **2FA accounts**: service name, account name, secret key and code settings (algorithm, digits, period/counter), plus the sites and form fields you linked to an account.
- **Settings**: theme, colour and autofill preferences.
- **Sign-in name (temporary)**: the username/e-mail you type on a sign-in page is remembered for up to 30 minutes in the browser's session memory, only to pick the right account when several accounts are used on one site. It is cleared when the browser closes. Passwords are never read or stored.

All of this is stored locally with the browser's `chrome.storage` API. If you set a password, the accounts are encrypted with AES-256-GCM (key derived with PBKDF2) before they are saved.

## What leaves your device
- **Nothing is sent to the developer or any third party.** The extension has no server, no analytics, no tracking, no ads.
- **Optional sync**: if you turn on "Sync via Google account", the (encrypted, if a password is set) vault is copied through your browser's own sync (`chrome.storage.sync`) to your other browsers signed in to the same profile. This is handled by your browser vendor under their privacy policy.
- **Export**: backups are only created when you click Export, and saved as a file on your computer.

## Page access
By default the extension has no access to any website. It reads the current page only right after you ask it to (clicking the toolbar button, the right-click menu or a keyboard shortcut), to find a code field or to capture the visible tab when you choose "Scan QR from screen". Automatic insertion works only on the sites you explicitly allowed when linking a field; you can revoke that by unlinking the site. Page content is never collected or transmitted; captured screenshots are decoded locally and discarded immediately.

## Camera
The camera is used only on the extension's own "Add account" page when you choose Camera, only to read a QR code locally. No images are stored or sent.

## Your control
You can view, export, edit or delete every account in the extension at any time. Removing the extension deletes all locally stored data.

## Children
The extension is not directed at children and collects no personal data from anyone.

## Changes
Changes to this policy will be published in this file in the project repository.

## Contact
Open an issue at https://github.com/gicmol/autoauth/issues
