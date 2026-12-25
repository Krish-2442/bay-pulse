# BayPulse

[![Verify BayPulse](https://github.com/Krish-2442/bay-pulse/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Krish-2442/bay-pulse/actions/workflows/ci.yml)
[![Tests](https://img.shields.io/badge/tests-641%20passing-2ea44f)](#core-engineering-guarantees)
[![Live demo](https://img.shields.io/badge/demo-baypulse.pages.dev-0e6c66)](https://baypulse.pages.dev)

Dock appointment scheduling, live yard operations and carrier billing for warehouses.
Carriers book a door, gate staff run the yard on a live board, and every charge lands in a double-entry ledger.

**Live demo:** [baypulse.pages.dev](https://baypulse.pages.dev). The API runs on Render's free plan, which sleeps when idle, so the first request can take about 50 seconds to wake it.

**Tests:** 641 automated tests: 427 unit/HTTP + 214 PostgreSQL/Redis & race tests.

**Stack:** TypeScript, Node 24, Express 5, PostgreSQL 17, Prisma 7, Redis, BullMQ, React 19, Vite, Tailwind CSS 4, Docker, GitHub Actions.

- [Try the live demo](#try-the-live-demo)
- [Architecture](#architecture)
- [Core engineering guarantees](#core-engineering-guarantees)
- [Key trade-offs](#key-trade-offs)
- [Known scope limits](#known-scope-limits)
- [Local quickstart](#local-quickstart)

## Try the Live Demo

All demo accounts share the password `BayPulse#2026`.

| Role | Email | Organization |
|---|---|---|
| Operator admin | `ananya.kulkarni@sahyadriagro.test` | Sahyadri Agro Foods |
| Gate clerk | `gate.bhiwandi@sahyadriagro.test` | Sahyadri Agro Foods |
| Carrier dispatcher | `dispatch@deccanfreight.test` | Deccan Freight Lines |
| Carrier dispatcher | `bookings@konkanroadways.test` | Konkan Roadways |
| Carrier dispatcher | `ops@ghatscoldchain.test` | Western Ghats Cold Chain |

### Two-minute walkthrough

Use a normal window for the carrier and a private window for the operator, so both stay signed in.

1. **Open both sides.** Sign in as `dispatch@deccanfreight.test` and open **Book a slot**. In the private window, sign in as the operator admin and open **Live Yard Board**.
2. **Book a slot.** As the carrier, look up booking code `BHW1-7KQ2`, keep the door type on **Dry**, pick a time and book it. With the board on the same date, the new tile appears without a reload.
3. **Download the gate pass.** In **My appointments**, open the booking and choose **Download gate pass**. A background worker renders the PDF, and the API returns a link that expires after 15 minutes. Do this before step 4, because a pass is no longer issued once the truck has left.
4. **Run the yard.** As the operator, open the booking under **Appointments** and choose **Check in**, **Mark at door**, then **Complete departure**. The carrier's window follows each change live.
5. **Read the charges.** The departure summary shows dwell time, the lumper (unloading) charge and any detention credit. **Ledger & statements** shows the debit and credit lines behind it.
6. **Check the balance.** As the carrier, open **Balances & payments** to see the new amount. **Pay balance** creates a test order and explains how it would settle.

The warehouse runs 06:00 to 22:00 India time and needs 30 minutes of notice, so pick tomorrow if today is closed. If another visitor's truck is still at your door, use **Move door** first.

A quick visit only produces a lumper charge of ₹25 per pallet. Detention starts after 120 free minutes and bills ₹500 for each completed 15 minutes. The seeded 30-day history includes visits where both were netted in one journal.

### What the demo does differently

- **Shared accounts are protected.** `DEMO_MODE` stops the `.test` accounts from changing facilities, doors, team members or webhook endpoints. The queue dashboard is read-only.
- **No real money moves.** The demo uses a stub payment gateway. An order settles only when a Razorpay-format webhook with a valid HMAC-SHA256 signature arrives. That path is tested with a signed webhook simulator and `curl`, not with real payments.
- **Demo addresses get no email.** Messages to `.test` addresses are skipped on purpose.

## Architecture

```mermaid
flowchart LR
    browser("Browser<br/>React 19 app")

    subgraph pages["Cloudflare Pages"]
        spa("Static web app")
        proxy("Pages Function<br/>same-origin proxy")
    end

    subgraph render["Render (Docker, free plan)"]
        api("Express 5 API<br/>REST and SSE")
        workers("Embedded BullMQ workers<br/>timers, email, PDFs, webhooks")
        redis[("Render Key Value<br/>noeviction")]
    end

    postgres[("Neon<br/>PostgreSQL 17")]
    storage[("Tigris<br/>S3-compatible storage")]
    email("Brevo<br/>HTTPS email API")
    webhook("Signed payment webhook")

    browser --> spa
    browser -->|"/api requests and live updates"| proxy
    proxy --> api
    webhook -->|"HMAC-SHA256"| api
    api -->|"locked transactions"| postgres
    api -->|"cache, limits, Pub/Sub, jobs"| redis
    redis --> workers
    workers --> postgres
    workers -->|"PDF upload"| storage
    workers --> email
    browser -->|"presigned download"| storage
```

- **One origin.** The proxy keeps the API on the same origin as the web app, so the refresh cookie stays first-party with `SameSite=Strict`.
- **One image, two layouts.** The live demo runs workers inside the API process with `EMBEDDED_WORKERS=true`. Docker Compose can run the API and worker as separate containers.
- **PostgreSQL decides, Redis helps.** Bookings, statuses and money are settled in PostgreSQL. Redis holds caches, rate limits, idempotency keys, live-update channels and job queues.
- **Modular monolith.** Domain code lives in [`src/modules`](src/modules), and database, queue, payment, mail and storage adapters live in [`src/infra`](src/infra).

### Data model

Eleven tables in third normal form. Money is stored as whole paise in `INTEGER` columns, and balances are always computed from ledger lines. The diagram shows the main columns; the full definition is in [`prisma/schema.prisma`](prisma/schema.prisma) and the [SQL migration](prisma/migrations/20261201090000_init/migration.sql).

```mermaid
erDiagram
    organizations |o--o{ users : "employs"
    users ||--o{ oauth_accounts : "links"
    users ||--o{ refresh_tokens : "holds"
    organizations ||--o{ subscriptions : "buys"
    organizations ||--o{ facilities : "operates"
    facilities ||--o{ dock_doors : "has"
    dock_doors ||--o{ appointments : "hosts"
    organizations ||--o{ appointments : "books as carrier"
    appointments ||--o{ appointment_events : "records"
    users |o--o{ appointment_events : "acts in"
    appointment_events ||--o{ ledger_entries : "posts"
    appointments |o--o{ payments : "anchors"
    subscriptions |o--o| payments : "paid by"
    payments |o--o| appointment_events : "captured in"

    organizations {
        uuid id PK
        enum type
        enum status
    }
    users {
        uuid id PK
        uuid organization_id FK
        varchar email UK
        enum role
    }
    oauth_accounts {
        uuid id PK
        uuid user_id FK
        enum provider
        varchar provider_user_id
    }
    refresh_tokens {
        uuid id PK
        uuid user_id FK
        uuid family_id
        char token_hash UK
        uuid replaced_by_id FK
    }
    subscriptions {
        uuid id PK
        uuid organization_id FK
        timestamptz period_start
        timestamptz period_end
    }
    facilities {
        uuid id PK
        uuid organization_id FK
        varchar timezone
        char booking_code UK
        smallint max_daily_appointments
    }
    dock_doors {
        uuid id PK
        uuid facility_id FK
        varchar code
        enum door_type
    }
    appointments {
        uuid id PK
        uuid dock_door_id FK
        uuid carrier_org_id FK
        timestamptz starts_at
        timestamptz ends_at
        enum status
    }
    appointment_events {
        uuid id PK
        uuid appointment_id FK
        uuid actor_user_id FK
        uuid payment_id FK
        enum event_type
        timestamptz occurred_at
    }
    ledger_entries {
        uuid id PK
        uuid event_id FK
        enum account
        enum direction
        int amount_paise
    }
    payments {
        uuid id PK
        uuid appointment_id FK
        uuid subscription_id FK
        int amount_paise
        enum status
        varchar gateway_order_id UK
    }
```

## Core Engineering Guarantees

Each guarantee has a test that runs in CI. The race tests send overlapping requests against real PostgreSQL and check the resulting rows, not only the status codes.

| Guarantee | How it works | Proven by |
|---|---|---|
| A door is never double-booked | Facility row lock, with a PostgreSQL `EXCLUDE USING gist` constraint on door and time range as the final guard. 12 parallel requests for the last door give one `201` and eleven `409`s. | [`booking-races.test.ts`](tests/race/booking-races.test.ts) |
| The daily cap holds under load | Bookings are counted while the facility row is held with `SELECT ... FOR UPDATE`. | [`booking-races.test.ts`](tests/race/booking-races.test.ts) |
| Crossing writes do not deadlock | One global lock order, with rows sorted by id. The lock helper throws if code goes out of order, and deadlock victims are retried. | [`transactions.test.ts`](tests/db/transactions.test.ts), [`booking-races.test.ts`](tests/race/booking-races.test.ts) |
| A truck is either checked in or a no-show | Both paths lock the appointment, then make a guarded status update. A fee is posted only if the no-show wins. | [`check-in-no-show.test.ts`](tests/race/check-in-no-show.test.ts) |
| The ledger always balances and is append-only | A deferred trigger checks debits against credits at `COMMIT`. Other triggers reject `UPDATE`, `DELETE` and `TRUNCATE`, even from the table owner. | [`ledger-and-audit.test.ts`](tests/db/ledger-and-audit.test.ts) |
| A payment is captured once | The signature is checked over the raw bytes, then a guarded transition runs under row locks. Ten parallel deliveries post one journal, and a capture that arrives after expiry still settles. | [`payment-capture-expiry.test.ts`](tests/race/payment-capture-expiry.test.ts), [`payments.test.ts`](tests/db/payments.test.ts) |
| A retried request does not run twice | `Idempotency-Key` is claimed in Redis, and the saved response is replayed for 24 hours. | [`idempotency.test.ts`](tests/db/idempotency.test.ts) |
| A replayed refresh token ends the session | Tokens rotate on every use and are stored only as hashes. Reusing an old one revokes the whole token family. | [`auth-flow.test.ts`](tests/db/auth-flow.test.ts) |
| Outbound webhooks cannot reach private networks | Every DNS answer is checked, the connection is pinned to the checked IP, and redirects are not followed. | [`ssrf-guard.test.ts`](tests/unit/ssrf-guard.test.ts) |
| The API uses a least-privilege database role | It has no `DELETE` or `TRUNCATE`, and can update only lifecycle columns on bookings, payments and subscriptions. | [`privileges.test.ts`](tests/db/privileges.test.ts) |

The [`Verify BayPulse`](.github/workflows/ci.yml) job runs these tests on every pull request. It also checks formatting, lint, types and schema drift, and builds both Docker images and confirms they run as a non-root user.

## Key Trade-Offs

| Choice | Instead of | Why | Cost |
|---|---|---|---|
| PostgreSQL with an exclusion constraint | MongoDB | "No overlapping time range on this door" becomes a database rule, next to foreign keys and multi-row transactions. | Constraints and triggers are hand-written SQL, so CI checks for drift. |
| Modular monolith | Microservices | Booking, status and ledger changes commit in one transaction. | All modules deploy together. |
| SSE with Redis Pub/Sub | WebSockets | Updates only flow from server to browser, over plain HTTP. | Delivery is at most once, so clients reload a snapshot on every reconnect. |
| `SUM()` over the ledger with a short cache | A stored balance column | A balance cannot drift away from the lines behind it. | A cache miss reads the full history for that operator and carrier. |
| Free hosting with catch-up on startup | Paid always-on hosting | The demo costs nothing. After waking, the API looks for missed no-shows, expired payment orders and missing statements. | Cold starts, and timers can run late while the host sleeps. |
| Floci S3 emulator in tests and CI | Mocked storage | Tests cover the real SDK, presigned URLs and error handling with no cloud account. | Bucket policies and IAM are not covered. |

## Known Scope Limits

- **No transactional outbox yet.** A crash between a database commit and the job enqueue can lose an email or an outbound webhook. Missed no-shows are swept up later, and a missing gate pass or receipt is rebuilt when someone downloads it.
- **No password reset.** Accounts can use email and password, Google or GitHub, but there is no forgotten-password flow.
- **Payments are not proven against Razorpay itself.** The adapter exists, but the demo uses the stub gateway. Refunds and disputes are not handled.
- **Queued jobs can be lost on the demo host.** Its free Redis has no persistence, so a restart can drop queued reminder and detention emails.
- **No published load benchmarks.** The race tests prove correctness under contention, not throughput.
- **Light frontend coverage.** The web app is type-checked and some of its logic is unit-tested, but there are no component or browser tests.

## Local Quickstart

You need Node 24 or newer, npm, and Docker with Compose.

**1. Clone the repository and start PostgreSQL, Redis, Mailpit, Floci and Dozzle:**

```bash
git clone https://github.com/Krish-2442/bay-pulse.git
cd bay-pulse
cp .env.example .env
docker compose up -d --wait
```

**2. Install packages, create the tables and load the demo data:**

```bash
npm ci
npm --prefix web ci
npm run db:generate
npx prisma migrate deploy
npm run db:seed
```

**3. Start each process in its own terminal:**

```bash
npm run dev
```

```bash
npm run dev:worker
```

```bash
npm --prefix web run dev
```

Open [localhost:5173](http://localhost:5173) and sign in with a [demo account](#try-the-live-demo). The worker sends email and renders PDFs, so gate passes stay pending without it. Google and GitHub sign-in need your own OAuth credentials in `.env`.

| Local tool | Address | Use it for |
|---|---|---|
| API reference | [localhost:4000/api/docs](http://localhost:4000/api/docs) | Browse and try the OpenAPI endpoints |
| Mailpit | [localhost:8025](http://localhost:8025) | Read the emails the app sends |
| Floci | `http://localhost:4566` | S3-compatible storage for PDFs |
| Dozzle | [localhost:8080](http://localhost:8080) | Container logs |

**4. Run the tests:**

```bash
npm test
```

```bash
npm run test:db
```

`npm test` needs no running services. `npm run test:db` includes the race tests and needs the Compose services. It uses a separate test database and never touches your development data.
