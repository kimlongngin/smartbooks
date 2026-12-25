# Nexora Business — Mobile Application (Flutter)

Cross-platform Android & iOS mobile application for **Nexora**, allowing business owners, managers, and employees to manage daily operations in one adaptive app backed by the existing Nexora Node.js/Express + PostgreSQL platform.

## Architecture

Clean feature-based architecture under `lib/`:
- `lib/core/` — `config`, `theme` (Light/Dark + `Noto Sans Khmer`), `l10n` (EN / ខ្មែរ), `network` (Dio + `Authorization: Bearer` + `X-Company-Id`), `storage` (`FlutterSecureStorage` + idempotent `OfflineDraftQueue`), `router` (`GoRouter` with permission-gated bottom navigation).
- `lib/features/auth/` — Login, biometric unlock, multi-company switching, RBAC & subscription bootstrap.
- `lib/features/dashboard/` — Single adaptive screen switching between **Manager Overview** and **Employee Workspace** based on backend effective permissions.
- `lib/features/tasks/` — Unified CRM tasks & Leave approval center.
- `lib/features/inbox/` — Live Sales Inbox (Facebook, Telegram, TikTok) with AI/Human takeover badges.
- `lib/features/pos/` — Mobile POS catalog, cart, live checkout, and offline draft order fallback.
- `lib/features/attendance/` — Employee check-in/check-out & leave balances.
- `lib/features/modules/` — Finance summary, Dynamic Forms, and Nexora AI Business Assistant (EN + ខ្មែរ).
- `lib/features/profile/` — Company switcher, EN/ខ្មែរ toggle, Dark Mode, Biometric toggle, Offline Sync Queue, and Sign Out.

## Backend Mobile Endpoints (`/api/v1/mobile`)

| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `POST` | `/api/v1/mobile/auth/login` | Authenticate user and return Bearer token + company list |
| `POST` | `/api/v1/mobile/auth/refresh` | Rotate session Bearer token |
| `POST` | `/api/v1/mobile/auth/logout` | Revoke active mobile session |
| `GET` | `/api/v1/mobile/bootstrap` | Return user, companies, subscription entitlements & effective RBAC permissions |
| `GET` | `/api/v1/mobile/dashboard` | Real DB metrics for Manager Overview & Employee Workspace |
| `GET` | `/api/v1/mobile/tasks` | Unified CRM tasks and pending manager approvals |

All existing `/api/v1/*` endpoints (POS, HR/Attendance, Sales Inbox, Accounting, Forms, AI Sales Agent) accept `Authorization: Bearer <token>` and `X-Company-Id: <companyId>`.

## Running Locally

1. Ensure the Nexora API server is running on port `4000`.
2. Install packages:
   ```bash
   cd /Users/nginkimlong/SME-Dashboard/nexora-mobile
   flutter pub get
   ```
3. Run on iOS Simulator:
   ```bash
   flutter run --dart-define=API_BASE_URL=http://127.0.0.1:4000/api/v1
   ```
4. Run on Android Emulator:
   ```bash
   flutter run --dart-define=API_BASE_URL=http://10.0.2.2:4000/api/v1
   ```
5. Run on a Physical Phone over Local Wi-Fi (same Wi-Fi network as your Mac/server):
   ```bash
   flutter run --dart-define=API_BASE_URL=http://192.168.1.4:4000/api/v1
   ```
   Or tap **Server API URL** on the Login screen, type just your Wi-Fi IP (e.g. `192.168.1.4`), and tap the network-check icon to test the connection before signing in.

## Building for Release

### Android (APK / Play Store AAB)
```bash
flutter build appbundle --release --dart-define=API_BASE_URL=https://api.yourdomain.com/api/v1
# Output: build/app/outputs/bundle/release/app-release.aab
```

### iOS (App Store IPA)
```bash
flutter build ipa --release --dart-define=API_BASE_URL=https://api.yourdomain.com/api/v1
# Output: build/ios/ipa/nexora_business.ipa
```

## Automated Tests

```bash
flutter analyze
flutter test
```
