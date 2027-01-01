# BayPulse

[![Verify BayPulse](https://github.com/Krish-2442/bay-pulse/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Krish-2442/bay-pulse/actions/workflows/ci.yml)
[![Live demo](https://img.shields.io/badge/demo-baypulse.pages.dev-0e6c66)](https://baypulse.pages.dev)
![Tests](https://img.shields.io/badge/tests-730%20passing-2ea44f)

BayPulse helps warehouses schedule dock appointments, manage trucks in the yard and bill carriers.<br>
Dispatchers book a slot, gate staff track the truck on a live board, and both sides can see how the visit changed the balance.

[Open the live demo](https://baypulse.pages.dev) · The API runs on Render's free tier. The first request after an idle period can take about a minute.

**Stack** · TypeScript, React 19, Vite, Node.js, Express 5, Prisma, PostgreSQL 17, Redis, BullMQ, Docker, GitHub Actions

Our two-person team used feature branches and pull requests to coordinate work on the API, deployment, React screens and validation.

## Try the Live Demo

Use the shared password `BayPulse#2026`. Open a regular window for the carrier and a private window for the operator so the sessions stay separate.

| Role | Email | Organization |
| --- | --- | --- |
| Carrier dispatcher | `dispatch@deccanfreight.test` | Deccan Freight Lines |
| Operator admin | `ananya.kulkarni@sahyadriagro.test` | Sahyadri Agro Foods |
| Gate clerk | `gate.bhiwandi@sahyadriagro.test` | Sahyadri Agro Foods |
| Carrier dispatcher | `bookings@konkanroadways.test` | Konkan Roadways |
| Carrier dispatcher | `ops@ghatscoldchain.test` | Western Ghats Cold Chain |

### 2-Minute Walkthrough

1. **Watch the board.** As the operator admin, open **Live Yard Board** and select tomorrow.
2. **Book a truck.** As the Deccan dispatcher, open **Book a slot**, enter `BHW1-7KQ2` and pick a free **Dry** slot for tomorrow. Enter 4 pallets and a load reference, then confirm. Watch the booking appear in the operator window.
3. **Get the pass.** In **My appointments**, open the booking and choose **Download gate pass** before departure.
4. **Run the visit.** As the operator, open the booking in **Appointments**. Choose **Check in**, **Mark at door**, then **Complete departure**. If the assigned door is occupied, use **Move door** first.
5. **Follow the charge.** A short visit adds ₹100 for unloading 4 pallets at ₹25 each. Compare the operator's **Ledger & statements** with the carrier's **Balances & payments**.

### Demo Mode

Shared accounts can run visits, but changes to facilities, doors, team membership and webhook endpoints are restricted. Demo addresses receive no email. **Pay balance** creates a simulated order and moves no real money.

## Key Highlights

- **Concurrent booking.** When multiple dispatchers request the last available door for the same time, only one booking succeeds.
- **Live yard board.** Server-Sent Events (SSE) deliver booking and truck updates. The board refreshes its data after reconnecting.
- **Double-entry billing.** Charges and credits use whole paise, and every journal balances debits against credits.
- **Safe retries.** Reusing an idempotency key protects booking and checkout requests from duplicate processing. Signed payment webhooks prevent repeated settlement.
- **Background workers.** BullMQ workers generate PDF gate passes, receipts and statements, and run timers for reminders and missed appointments.

## Architecture

Cloudflare Pages serves the React app and forwards API requests to Render. The API and workers share one deployment on the live demo.

```mermaid
flowchart LR
    browser("Browser") --> pages("Cloudflare Pages")
    pages --> api("Render API")
    api --> db[("Neon PostgreSQL")]
    api --> redis[("Redis")]
    redis --> jobs("Render workers")
    jobs --> db
    jobs --> files("Tigris object storage")
    browser -->|"Download PDFs"| files
```

## Local Quickstart

Use Node.js `>=24.7.0`, npm and Docker Desktop with Compose.

### 1. Start the local services

```bash
git clone https://github.com/Krish-2442/bay-pulse.git
cd bay-pulse
cp .env.example .env
docker compose up -d --wait
```

### 2. Install packages and seed the database

```bash
npm ci
npm --prefix web ci
npm run db:generate
npx prisma migrate deploy
npm run db:seed
```

### 3. Run the app

From the repository root, start each process in a separate terminal.

| Process | Command |
| --- | --- |
| API | `npm run dev` |
| Background worker | `npm run dev:worker` |
| Web app | `npm --prefix web run dev` |

Open [localhost:5173](http://localhost:5173) and use a [demo account](#try-the-live-demo). For a new account, open [Mailpit](http://localhost:8025), follow the verification link and enter the password you chose during registration. Floci provides local object storage for PDFs.

### 4. Run the checks

**730 passing Vitest tests** · 473 unit and HTTP tests + 257 database and race tests.

| Command | What it checks |
| --- | --- |
| `npm test` | Unit tests, including frontend logic, and HTTP tests without running services |
| `npm run test:db` | Database and race tests using local PostgreSQL, Redis and Floci. The suite resets `baypulse_test` and Redis database 1. |
| `npm run db:drift` | Compares the database structure Prisma can represent against the migration history. Database tests cover custom triggers. |
| `npm run lint` | ESLint for the backend, tests and root tooling |
| `npm run typecheck` and `npm --prefix web run typecheck` | TypeScript checks for both packages |
