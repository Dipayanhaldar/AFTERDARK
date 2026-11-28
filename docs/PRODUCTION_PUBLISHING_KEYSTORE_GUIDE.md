# AFTERDARK Production Publishing, Keystore & Store Review Guide

This document contains step-by-step instructions for:
1. **Managing your private Android Signing Keystore** securely in GitHub Actions Secrets (never committing or publishing `.jks` files or passwords).
2. **Publishing to Uptodown Android App Store (`developers.uptodown.com`)** with GitHub Release auto-update sync.
3. **Publishing to PhonePe Indus Appstore** with matching signed AAB/APK builds and accurate peer-to-peer UPI partner gifting disclosures.
4. **Publishing to Microsoft Store** (Windows 10/11 PWA via PWABuilder).

---

## 1. Private Android Signing Keystore Setup (Mandatory Security Practice)

Never commit `.jks`, `.keystore`, or password files to Git, and never upload a private `.jks` file to GitHub Releases or build artifacts.

### 1.1 Generate a Dedicated Production Upload Keystore Offline
Run on your trusted local machine (outside the repository directory):

```bash
keytool -genkeypair -v \
  -keystore afterdark-upload.jks \
  -storetype JKS \
  -alias afterdark_upload \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10950
```

Choose a strong random password and store the `.jks` file and password in an encrypted password manager / offline backup.

### 1.2 Add Signing Secrets to GitHub Actions
Encode the keystore to Base64 locally (without committing the output):

```bash
base64 -w 0 afterdark-upload.jks
```

In your GitHub repository → **Settings** → **Secrets and variables** → **Actions**, configure these 4 repository secrets:
- `ANDROID_KEYSTORE_BASE64`: Base64 string of `afterdark-upload.jks`
- `ANDROID_KEYSTORE_PASSWORD`: Your private keystore password
- `ANDROID_KEY_ALIAS`: Your key alias (for example `afterdark_upload`)
- `ANDROID_KEY_PASSWORD`: Your private key password

Once these 4 secrets are configured, `.github/workflows/android-apk.yml` automatically signs all release APKs and AABs using your private keystore and publishes only the signed binaries, store graphics, and public `SIGNING_FINGERPRINTS.txt` / `SHA256SUMS.txt` files to GitHub Releases.

---

## 2. Uptodown Android App Store: Upload & GitHub Release Auto-Sync

### 2.1 Which Exact APK to Upload to Uptodown
From your signed GitHub Release (`https://github.com/Dipayanhaldar/AFTERDARK/releases/latest`), upload:
- **Primary File:** **`AFTERDARK-uptodown-universal.apk`** (`com.afterdark.universe`)
  - Universal Architecture: `arm64-v8a`, `armeabi-v7a`, `x86_64`, `x86`
  - Zero Google Play Services dependency
  - Signed with V1 + V2 RSA-2048 via your private GitHub Actions secret keystore

### 2.2 Uptodown Console Fields
| Field on Uptodown Console | Value |
| :--- | :--- |
| **App Name / Title** | `AFTERDARK` |
| **Package Name** | `com.afterdark.universe` |
| **Category** | `Social` → `Communication` |
| **License / Price** | `Free` |
| **Age Rating / Mature Content** | `18+ (Adults Only — Consent-First Couple & Bestie Chat)` |
| **Requires Google Play Services?** | `No` |
| **Official Website URL** | `https://afterdark-social-universe.vercel.app` |
| **GitHub Releases URL** | `https://github.com/Dipayanhaldar/AFTERDARK/releases/latest` |
| **Direct Latest APK Feed URL** | `https://github.com/Dipayanhaldar/AFTERDARK/releases/latest/download/AFTERDARK-uptodown-universal.apk` |
| **Privacy Policy URL** | `https://afterdark-social-universe.vercel.app/privacy-policy.html` |
| **App Icon (512x512)** | `afterdark-icon-512x512.png` |
| **Promotional Banner (1024x500)** | `feature-graphic-1024x500.png` |

> Never enter personal phone numbers, home addresses, or personal UPI IDs in public store developer fields.

### 2.3 Automatic Updates via GitHub Releases
1. Whenever a new commit is pushed to `main` and the 4 signing secrets are configured, `.github/workflows/android-apk.yml` builds the updated APK with a strictly higher `versionCode` (`202608 + run_number`) and updates `/releases/latest`.
2. In the Uptodown Developer Console, enable **"Auto-fetch new versions from GitHub Releases"** pointing to `https://github.com/Dipayanhaldar/AFTERDARK/releases/latest`.
3. Optionally set the `UPTODOWN_WEBHOOK_URL` GitHub Actions secret if Uptodown provides an instant-notify webhook URL.

---

## 3. PhonePe Indus Appstore & Peer-to-Peer UPI Gifting Disclosure

### 3.1 Consistent Signing Across Uploads
- Always sign `com.afterdark.universe.aab` and `com.afterdark.universe.apk` using the same private keystore configured in your GitHub Actions secrets.
- Verify the public SHA-1 / SHA-256 fingerprints in `SIGNING_FINGERPRINTS.txt` before submitting updates.

### 3.2 Peer-to-Peer Partner UPI Gifting (No Merchant Collection)
- AFTERDARK is a 100% free social app and does **not** process merchant payments, collect funds, or charge commissions.
- The optional **Send Partner a Gift via UPI** feature lets a user manually enter their matched chat partner's UPI ID, gift amount, and optional note to generate a standard `upi://pay` intent that hands off directly to the user's chosen installed UPI app (PhonePe, Google Pay, Paytm, BHIM, or any UPI app).
- AFTERDARK never asks for UPI PINs, banking credentials, or passwords, and never fabricates payment confirmations or transaction IDs; status remains **Pending / Unverified** until confirmed directly inside the user's UPI app or bank statement.

---

## 4. Microsoft Store Publishing Guide (Windows 10/11 PWA)

1. Go to **[https://www.pwabuilder.com](https://www.pwabuilder.com)** and enter `https://afterdark-social-universe.vercel.app`.
2. Click **"Package for Store"** → **"Windows"**:
   - **Package ID:** `com.afterdark.universe`
   - **App Name:** `AFTERDARK`
   - **Publisher Display Name:** `AFTERDARK Official`
3. Upload the generated `.msixbundle` to **[partner.microsoft.com/dashboard](https://partner.microsoft.com/dashboard)**.

---

## 5. Notes for Store Reviewers

- **Live Web URL:** `https://afterdark-social-universe.vercel.app`
- **Guest Portal URL:** `https://afterdark-social-universe.vercel.app/guest`
- **Privacy Policy URL:** `https://afterdark-social-universe.vercel.app/privacy-policy.html`
- **Authentication:** Sign in on the Host portal via Google Sign-In or email/password, generate a private 1-on-1 QR code and 6-digit OTP, and open the generated `/guest` link on a second browser/device to verify end-to-end encrypted chat.
- **Partner UPI Gifting:** Peer-to-peer only; requires entering a recipient UPI ID manually and delegates execution to installed UPI apps without in-app payment processing.
