# AutoBooks (SmartBooks) — Enterprise ERP, POS, Banking, HR & AI Platform

**AutoBooks** is a full-stack bilingual (**English / ខ្មែរ**) enterprise business management platform built for SMEs in Cambodia and Southeast Asia. It combines a **Web ERP**, **Node.js/PostgreSQL API & Background Worker**, **AI Assistant & Knowledge Engine**, and a **Cross-Platform Flutter Mobile & Tablet App (iOS & Android)**.

---

## Core Modules

- **POS & Sales Commerce**: Split-screen Tablet & Smartphone POS register (`Hold`, `Reset`, `Pay Now`), barcode & AI photo product lookup, Fixed/% discounts, shipping, KHQR / Cash / Bank / Card checkout, thermal **Invoice POS** receipt & PDF printing, Quotations, Table QR Ordering, Social Commerce (Facebook/Telegram), and AI Sales Studio.
- **Smart Accounting & GDT Tax**: CIFRS for SMEs double-entry General Ledger, Chart of Accounts, Journal Entries, Payables/Expenses, Profit & Loss, Balance Sheet, Trial Balance, A/R & A/P Aging, Month-End Close checklist, and Cambodia GDT VAT / ToS / WHT / PToI compliance.
- **Smart Banking & Treasury**: Bank & cash accounts, Bank Register with running balance, Write Checks / Direct Payments, Undeposited Funds & Make Deposits, Internal Fund Transfers, Bank Statement Imports & Reconciliation, Corporate Credit Cards, Loan Manager, and Other Names List.
- **Inventory & Procurement**: Multi-warehouse stock levels, barcode scanning, receive/remove/stock count, Vendor Center, Purchase Orders, Goods Receipts, and Supplier Bills.
- **HR, Payroll & Employee Portal**: Employee Directory, QR Attendance Stations, Overtime & Leave Management, Cambodia GDT Tax on Salary (ToS) & NSSF calculation, Bilingual Payslips, and Staff Self-Service.
- **Multilingual AI Assistant & Voice**: Local Ollama LLM + RAG Knowledge Engine (`pgvector` + `bge-m3`), Khmer / English / Chinese voice recognition (`Khmer_Whisper_Final`, `Whisper-large-v3-turbo`), translation (`NLLB-200`), and business tool calling.

---

## Repository Structure

```text
SME-Dashboard/
├── dataflow-ai/                  # Backend API, Worker, Web ERP & Shared Packages
│   ├── apps/
│   │   ├── api/                  # Express + TypeScript REST & SSE API (Port 4000)
│   │   ├── web/                  # React + Vite + Tailwind Web ERP (Port 5173)
│   │   └── worker/               # BullMQ + Redis background job worker
│   ├── packages/
│   │   ├── database/             # Prisma ORM schema, migrations & SQL modules
│   │   ├── dashboard-engine/     # Live BI & analytical query engine
│   │   ├── etl-engine/           # Spreadsheet / CSV / dataset ingestion engine
│   │   └── shared/               # Shared types, schemas & utilities
│   ├── knowledge_AI/             # RAG dataset registry & pipeline configs
│   ├── scripts/                  # AI dataset & knowledge automation scripts
│   ├── compose.yaml              # Docker Compose (PostgreSQL 16 + Redis 7 + App)
│   └── .env.example              # Environment configuration template
└── nexora-mobile/                # Flutter Smartphone & Tablet App (iOS / Android)
    ├── lib/
    │   ├── core/                 # Config, Theme, Bilingual i18n, Dio API, GoRouter, UI
    │   └── features/             # POS, Banking, Finance, Sales, Stock, HR, CRM, AI
    ├── ios/                      # iOS Xcode project (iPhone & iPad)
    ├── android/                  # Android Gradle project
    └── pubspec.yaml              # Flutter dependencies
```

> **Note on AI Models**: Local AI model weights (`dataflow-ai/model_AI/`, `*.bin`, `*.safetensors`, `*.gguf`, `*.pt`, `*.onnx`) and `.env` secrets are excluded from Git via `.gitignore`.

---

## Tech Stack & Libraries

### Backend API & Worker (`dataflow-ai/apps/api`, `apps/worker`)
| Category | Libraries |
| :--- | :--- |
| **Runtime & Framework** | Node.js (ESM), TypeScript `^5.6`, Express `^4.21`, `tsx` |
| **Database & Queue** | PostgreSQL 16 (`pg ^8.13`), Prisma ORM, Redis 7 (`ioredis ^5.4`), BullMQ `^5.25` |
| **Security & Validation** | `zod ^3.23`, `argon2 ^0.41`, `helmet ^8.0`, `express-rate-limit ^7.4`, `cookie-parser`, `sanitize-html` |
| **Documents, Excel & QR** | `pdfkit ^0.15`, `exceljs ^4.4`, `xlsx` (SheetJS), `qrcode ^1.5`, `jszip ^3.10`, `multer ^2.0`, `tesseract.js ^7.0` |
| **AI & Messaging** | Ollama (local LLM & `bge-m3` embeddings), `@anthropic-ai/sdk ^1.14`, `nodemailer ^6.10` |
| **Logging & Docs** | `pino ^9.5`, `pino-http ^10.3`, `swagger-ui-express ^5.0` |

### Web Frontend (`dataflow-ai/apps/web`)
| Category | Libraries |
| :--- | :--- |
| **Core** | React `^18.3`, TypeScript, Vite `^5.4`, React Router `^6.28` |
| **State & Data** | `@tanstack/react-query ^5.60`, Zustand `^5.0`, React Hook Form `^7.53`, `zod ^3.23` |
| **UI & Styling** | Tailwind CSS `^3.4`, Material Symbols, Inter & JetBrains Mono fonts |
| **Tables, Charts & Editors** | `@tanstack/react-table ^8.20`, Recharts `^2.13`, `react-grid-layout ^1.5`, `@xyflow/react ^12.3`, TipTap `^3.35`, `@dnd-kit`, `html5-qrcode ^2.3` |

### Mobile & Tablet App (`nexora-mobile`)
| Category | Libraries (`pubspec.yaml`) |
| :--- | :--- |
| **Framework & Navigation** | Flutter (Dart SDK `^3.14`), `flutter_riverpod ^2.6`, `go_router ^14.8` |
| **Networking & Storage** | `dio ^5.8`, `flutter_secure_storage ^9.2`, `shared_preferences ^2.5`, `local_auth ^2.3`, `uuid ^4.5` |
| **UI & Localization** | Material 3, `google_fonts ^6.2` (`Noto Sans Khmer`), `intl ^0.20`, `flutter_localizations` |
| **POS, Printing & Camera** | `printing ^5.15`, `mobile_scanner ^7.5`, `camera ^0.12`, `image_picker ^1.2`, `image ^4.13` |
| **Voice & Audio** | `speech_to_text ^7.0`, `flutter_tts ^4.2`, `record ^6.0`, `audioplayers ^6.8`, `path_provider ^2.1`, `url_launcher ^6.3` |

---

## Prerequisites

- **Node.js** 20+ & **npm** 10+
- **Docker** & **Docker Compose** (for PostgreSQL 16 and Redis 7)
- **Flutter SDK** 3.14+ (for mobile/tablet builds)
- **Xcode** (macOS, for iOS/iPadOS builds) or **Android Studio** (for Android builds)
- **Ollama** (optional, for local AI chat & embeddings)

---

## How to Run

### 1. Environment Setup
```bash
cd dataflow-ai
cp .env.example .env
# Edit .env to configure database credentials, JWT secrets, and optional Ollama/AI keys
```

### 2. Start PostgreSQL & Redis (Docker)
```bash
cd dataflow-ai
docker compose up -d postgres redis
```
- PostgreSQL runs on port `5440` (`localhost:5440`)
- Redis runs on port `6380` (`localhost:6380`)

### 3. Install Dependencies, Migrate & Seed Database
```bash
cd dataflow-ai
npm install
npm run db:generate
npm run db:migrate
npm run db:seed
```

### 4. Start Web, API & Worker (Development)
Run all services together:
```bash
cd dataflow-ai
npm run dev
```
Or run each service in its own terminal:
```bash
npm run dev:api       # API server    -> http://localhost:4000
npm run dev:worker    # BullMQ worker -> background jobs & ETL
npm run dev:web       # Web ERP       -> http://localhost:5173
```

### 5. Optional: Full Docker Stack
```bash
cd dataflow-ai
docker compose --profile app up -d --build
# Web -> http://localhost:8088 | API -> http://localhost:4000
```

### 6. Optional: Local AI Models (Ollama)
```bash
ollama pull qwen2.5:7b    # or your preferred local reasoning model
ollama pull bge-m3        # multilingual embedding model (Khmer, English, Chinese)
```
Run the AI Knowledge Acquisition & RAG pipeline:
```bash
cd dataflow-ai
npm run ai:datasets:discover
npm run ai:datasets:download
npm run ai:knowledge:prepare
npm run ai:knowledge:index
npm run ai:evaluate
```

---

## How to Run & Build the Mobile / Tablet App (`nexora-mobile`)

Ensure the AutoBooks API server is running on port `4000`.

```bash
cd nexora-mobile
flutter pub get
```

### Run on Simulator / Emulator
```bash
# iOS Simulator
flutter run --dart-define=API_BASE_URL=http://127.0.0.1:4000/api/v1

# Android Emulator
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:4000/api/v1
```

### Build & Install on a Physical iPhone / iPad (Same Wi-Fi)
Replace `<YOUR_MAC_IP>` with your Mac's local Wi-Fi IP (check with `ipconfig getifaddr en0`):
```bash
flutter devices
flutter build ios --release --dart-define=API_BASE_URL=http://<YOUR_MAC_IP>:4000/api/v1
flutter install -d <DEVICE_ID>
```

### Build for Android Release (APK / Play Store AAB)
```bash
flutter build apk --release --dart-define=API_BASE_URL=https://api.yourdomain.com/api/v1
# or App Bundle:
flutter build appbundle --release --dart-define=API_BASE_URL=https://api.yourdomain.com/api/v1
```

---

## Testing & Quality Checks

### Backend & Web
```bash
cd dataflow-ai
npm run typecheck
npm test
npm run test:e2e
```

### Mobile App
```bash
cd nexora-mobile
flutter analyze
flutter test
```
