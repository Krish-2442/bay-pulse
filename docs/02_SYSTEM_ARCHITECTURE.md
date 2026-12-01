# BayPulse: System Architecture (LOCKED)

> Locked 2026-11-30. Domain walkthrough and business context: `docs/01_PROJECT_PROPOSAL.md`. Decision records: `docs/adr/`.
> Invariants: money is `INTEGER` paise (never float) · instants are UTC `timestamptz`, converted to facility-local time only at the edges via `@date-fns/tz` · PostgreSQL is the source of truth, Redis is disposable · nothing financial depends on a background job running on time.

## 1. Locked Decisions
| ID | Decision |
|---|---|
| 8.1 A | Detention bills completed 15-minute blocks only: `floor(excess_minutes / 15) × detention_block_paise` |
| 8.2 A | Free-time clock starts at `max(check-in, starts_at)`; dwell = whole minutes (floored) from clock start to departure |
| 8.3 A | Dispatcher picks date, time, door type; BayPulse assigns the first free active door by `id ASC` (UUIDv7 = creation order) |
| 8.4 A | Facility routes for carriers are limited by the operator's plan (60 Free / 600 Pro per min); other carrier routes 60 |
| 8.5 | Walk-ins included (Section 5, rule 9) |
| R1 | Proposal `slot tstzrange` becomes `starts_at` + `ends_at` (`timestamptz`, Prisma-native); exclusion uses the expression `tstzrange(starts_at, ends_at, '[)')` |
| R2 | `subscriptions.status` dropped for strict 3NF: pending/active/expired derive from `period_start`, `period_end` and the clock |
| R3 | Gate pass key is versioned by its triggering event (`gate-passes/{appointmentId}/{eventId}.pdf`), so a rescheduled pass is never stale |
| R4 | Single origin in production: Caddy serves the SPA and proxies the API (first-party cookies, SSE-safe, no CORS dependence) |

## 2. Stack (exact versions pinned by lockfiles)
| Layer | Locked choice | Why / gotcha |
|---|---|---|
| Runtime | Node 24 LTS, strict TypeScript, ES modules (`"type": "module"`, `NodeNext`), `tsx` for dev | `.ts`/`.tsx` only; relative imports end in `.js` |
| HTTP | Express 5, `helmet`, `cors` allowlist, `cookie-parser`, `trust proxy = 1` | rejected promises reach the error handler automatically; `req.query` is a read-only getter, so validated input lives on `res.locals.input` |
| DB | PostgreSQL 17 + Prisma 7.4+ (`prisma-client` generator → `src/generated/prisma`, `prisma.config.ts`, `@prisma/adapter-pg`, `previewFeatures = ["partialIndexes"]`) | Rust-free client (alpine-safe); `$queryRaw`/`$executeRaw` for `FOR UPDATE`, range overlap, `SUM`; `dotenv/config` loads env |
| Contracts | Zod 4 + `@asteasolutions/zod-to-openapi` → `/api/openapi.json` → Scalar `apiReference({ url: '/api/openapi.json' })` at `/api/docs` | one schema drives validation, OpenAPI and `openapi-typescript` web types |
| Redis/queues | Redis 7 (`redis:7-alpine`, `noeviction`, AOF) + `ioredis` 5 + BullMQ 5 + `@bull-board/express` | Redis 7 needed for `GETDEL` and script-effects replication (`TIME` before writes) |
| Auth | `jose` (HS256 access JWT, `kid` header), `@node-rs/argon2` (argon2id m=19456 KiB, t=2, p=1), own `oauth.service.ts` for Google + GitHub (native `fetch`, `node:crypto` PKCE S256 + state, `jose` `createRemoteJWKSet` verifies Google ID tokens; GitHub verified email via `/user/emails`) | `arctic` dropped (deprecated July 2026); access token in memory only; refresh token in an httpOnly cookie |
| Payments | `razorpay` SDK (Test Mode) behind `PaymentAdapter`; local signed webhook simulator for tests/CI | only the signed webhook moves money |
| Files | `pdfkit` + `qrcode`; AWS SDK v3 `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (`forcePathStyle` on Floci) | Puppeteer banned (OOM on 1 GB) |
| Email/logs | Nodemailer (Mailpit dev, Resend SMTP prod); `pino` + `pino-http` | logs redact `authorization`, `cookie`, `ticket` |
| Time | `date-fns` 4 + `@date-fns/tz` (`new TZDate(y, m, d, hh, mm, tz)`) | never add 24 h to get "tomorrow" (DST) |
| Web | React 19 + Vite + React Router 7 + TanStack Query 5 + Tailwind CSS 4 (`@tailwindcss/vite`, CSS-first `@theme`) + `lucide-react` | React + Vite over Next.js: auth-gated SPA, no SEO/SSR need, static build served by Caddy on a 1 GB EC2 |
| Tests/bench | Vitest + Supertest against real Postgres/Redis/Floci in Docker; `autocannon` | race tests assert SQL invariants, not just status codes |

## 3. Directory Tree
```text
.github/workflows/ ci.yml · cd.yml
docker-compose.yml (infra default; api + worker under profile `app`) · docker/postgres/init.sql (roles + databases) · Dockerfile (targets api|worker) · .dockerignore · Caddyfile
package.json · tsconfig.json (typecheck) · tsconfig.build.json (src → dist) · eslint.config.mjs · .prettierrc · vitest.config.ts
prisma.config.ts · prisma/schema.prisma · prisma/migrations/** (raw-SQL objects)
prisma/seed.ts (Bhiwandi DC-1 reference data + 30-day history)
src/server.ts (HTTP, SSE drain, SIGTERM/SIGINT) · worker.ts · app.ts (middleware order)
src/config/env.ts (Zod env, fail fast)
src/shared/ app-error.ts · pg-errors.ts · bigint-json.ts · money.ts · facility-time.ts · ids.ts (UUIDv7) · logger.ts · timeout.ts
src/http/ request-id.ts · request-logger.ts (pino-http) · health.ts (/health, /ready) · error-handler.ts · validate.ts · openapi-registry.ts · openapi/*.openapi.ts
src/infra/db/ pg-pool.ts (shared `pg` Pool, `pingDatabase`) · prisma-client.ts · tx.ts (withTx, lock helpers, 40P01/40001 retry)
src/infra/redis/ redis-client.ts · sliding-window-limiter.ts · rate-limit.middleware.ts · idempotency.middleware.ts · pubsub.ts
src/infra/queue/ queues.ts · job-ids.ts · bull-board.ts · dead-letter.ts
src/infra/payment/ payment-adapter.ts · razorpay-adapter.ts · webhook-simulator.ts
src/infra/storage/ s3-client.ts · presign.ts
src/infra/mail/ mailer.ts · email.worker.ts · templates/*.ts
src/modules/identity/ auth.{routes,controller,service,middleware}.ts · oauth.service.ts · token.service.ts · orgs.{routes,controller,service}.ts · identity.validation.ts
src/modules/facilities/ facilities.{routes,controller,service}.ts · availability.service.ts · facilities.validation.ts
src/modules/appointments/ appointments.{routes,controller,service}.ts · yard.service.ts · state-machine.ts · departure-charges.ts · appointments.worker.ts · appointments.validation.ts
src/modules/ledger/ ledger.{routes,controller,service}.ts · journals.ts · ledger.worker.ts · ledger.validation.ts
src/modules/billing/ payments.{routes,controller,service}.ts · razorpay-webhook.controller.ts · subscriptions.service.ts · entitlements.middleware.ts · billing.worker.ts · webhooks.worker.ts · ssrf-guard.ts · billing.validation.ts
src/modules/documents/ documents.{service,worker}.ts · gate-pass.pdf.ts · receipt.pdf.ts · statement.pdf.ts
src/modules/stream/ stream.{routes,controller,service}.ts (tickets + SSE)
tests/ integration/*.test.ts · race/*.test.ts (7.1-7.5 invariants) · helpers/
bench/ *.bench.ts (autocannon scenarios)
web/ package.json · index.html (pre-paint theme script) · src/main.tsx · src/styles/theme.css
web/src/lib/ apiClient.ts (single-flight refresh, Idempotency-Key) · useEventStream.ts (ticket, SSE, snapshot)
web/src/components/ StatusBadge.tsx · DoorTypeChip.tsx · Money.tsx · DataTable.tsx · ThemeToggle.tsx
web/src/features/ auth/ · yard-board/ · appointments/ · carrier-portal/ · ledger/ · billing/ · settings/ · admin/
k8s/ base/ (api, worker, postgres, redis, floci, mailpit, gateway, hpa, pdb, migrate-job) · overlays/kind/
docs/ 01_PROJECT_PROPOSAL.md · 02_SYSTEM_ARCHITECTURE.md · adr/*.md · README.md (repo root)
```
Module boundaries: business modules `facilities`, `appointments`, `ledger`, `billing`; supporting `identity`, `documents`, `stream`. Modules import `infra/`, `shared/`, `http/` and other modules' services (plus guard middleware such as `requireAuth`, `requireFeature`) only, never controllers or routes. Prisma models are PascalCase singular mapped to snake_case plural tables (`@@map`, `@map`).

## 4. PostgreSQL Schema: 11 Tables, Strict 3NF (7 business + 4 infrastructure)
Every table: `id uuid` PK (UUIDv7, `newId()` in app code or Prisma `@default(uuid(7))`). FKs `ON DELETE RESTRICT`, except `oauth_accounts` and `refresh_tokens` → `users` `CASCADE`. `?` = nullable.

| Table | Columns | Constraints & indexes |
|---|---|---|
| `organizations` | `type org_type{OPERATOR,CARRIER}`, `name varchar(120)`, `status org_status{ACTIVE,SUSPENDED}=ACTIVE`, `webhook_url text?`, `webhook_secret_enc text?` (AES-256-GCM), `created_at timestamptz=now()` | CK `num_nonnulls(webhook_url, webhook_secret_enc) IN (0,2)`; CK `type = 'OPERATOR' OR webhook_url IS NULL` |
| `users` | `organization_id?`, `email varchar(254)`, `password_hash text?`, `display_name varchar(80)`, `role user_role?{OPERATOR_ADMIN,GATE_CLERK,CARRIER_DISPATCHER,PLATFORM_ADMIN}`, `email_verified_at?`, `created_at` | UQ `email`; CK `email = lower(email)`; CK `(organization_id IS NULL) = (role IS NULL OR role = 'PLATFORM_ADMIN')` (null role = onboarding); IX `(organization_id)` |
| `oauth_accounts` | `user_id`, `provider oauth_provider{GOOGLE,GITHUB}`, `provider_user_id varchar(64)`, `created_at` | UQ `(provider, provider_user_id)`; UQ `(user_id, provider)` |
| `refresh_tokens` | `user_id`, `family_id uuid`, `token_hash char(64)` (SHA-256 hex), `expires_at`, `revoked_at?`, `replaced_by_id?` (self FK), `created_at` | UQ `token_hash`; IX `(family_id)`, `(user_id)`; CK `replaced_by_id IS NULL OR revoked_at IS NOT NULL` |
| `subscriptions` | `organization_id` (operator), `plan plan_code{PRO}`, `period_start?`, `period_end?` | CK both-or-none; CK `period_end > period_start`; IX `(organization_id, period_end)`; 1:1 with its payment |
| `facilities` | `organization_id`, `name varchar(120)`, `timezone varchar(64)` (IANA), `booking_code char(9)` (`BHW1-7KQ2`), `opens_at time(0)`, `closes_at time(0)`, `slot_minutes`, `max_slots_per_booking`, `grace_minutes`, `free_minutes`, `late_cancel_window_minutes`, `max_daily_appointments` (all `smallint`), `detention_block_paise`, `lumper_pallet_paise`, `no_show_fee_paise`, `late_cancel_fee_paise` (all `int`), `created_at` | UQ `booking_code`; CK `slot_minutes IN (15,30,60)`, max slots 1-8, grace 0-120, free 0-1440, window 0-2880, daily cap 1-2000, every `*_paise >= 0`, `closes_at > opens_at`, open span divisible by slot length; IX `(organization_id, created_at)` |
| `dock_doors` | `facility_id`, `code varchar(10)`, `door_type door_type{DRY,REEFER}`, `is_active bool=true` | UQ `(facility_id, code)` |
| `appointments` | `dock_door_id`, `carrier_org_id` (→ organizations), `starts_at`, `ends_at`, `pallet_count smallint`, `load_reference varchar(40)`, `status appointment_status{CONFIRMED,CHECKED_IN,AT_DOOR,COMPLETED,CANCELLED,NO_SHOW}=CONFIRMED`, `is_walk_in bool=false` | CK `ends_at > starts_at`, `pallet_count 1-99`; EXCLUDE `appointments_no_overlap_per_door`; partial UQ `one_truck_at_each_door`; IX `(dock_door_id, starts_at)`, `(carrier_org_id, status, starts_at)`, partial `(starts_at) WHERE status = 'CONFIRMED'` (sweeper) |
| `appointment_events` | `appointment_id`, `event_type appointment_event_type{CONFIRMED,CHECKED_IN,AT_DOOR,COMPLETED,CANCELLED,NO_SHOW,RESCHEDULED,DOOR_CHANGED,PALLETS_UPDATED,PAYMENT_CAPTURED,FEE_WAIVED}`, `actor_user_id?` (null = system timer), `payment_id?`, `occurred_at timestamptz=now()` (DB clock only), `details jsonb?` (audit text only) | UQ `payment_id`; CK `(event_type = 'PAYMENT_CAPTURED') = (payment_id IS NOT NULL)`; partial UQ `(appointment_id, event_type)` for the 6 lifecycle types + `FEE_WAIVED`; IX `(appointment_id, occurred_at)`; append-only |
| `ledger_entries` | `event_id` (journal header), `account ledger_account{CARRIER_RECEIVABLE,LUMPER_REVENUE,DETENTION_EXPENSE,NO_SHOW_REVENUE,LATE_CANCEL_REVENUE,GATEWAY_CLEARING}`, `direction entry_direction{DEBIT,CREDIT}`, `amount_paise int` | CK `amount_paise > 0`; IX `(event_id)`; deferred balance trigger; append-only |
| `payments` | `appointment_id?` (settlement anchor), `subscription_id?`, `amount_paise int`, `status payment_status{CREATED,CAPTURED,EXPIRED}=CREATED`, `method payment_method?{UPI,CARD,OTHER}`, `gateway_order_id varchar(40)`, `gateway_payment_id varchar(40)?`, `captured_at?` (gateway time), `created_at` | CK `num_nonnulls(appointment_id, subscription_id) = 1`; CK `amount_paise > 0`; CK `(status = 'CAPTURED') = (gateway_payment_id IS NOT NULL)`; CK `num_nonnulls(gateway_payment_id, method, captured_at) IN (0,3)`; UQ `gateway_order_id`, `gateway_payment_id`, `subscription_id`; IX `(appointment_id)` |

| Hand-written SQL migration object | Definition | App mapping |
|---|---|---|
| `btree_gist` + `appointments_no_overlap_per_door` | `EXCLUDE USING gist (dock_door_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&) WHERE (status IN ('CONFIRMED','CHECKED_IN','AT_DOOR'))` | `23P01` → 409 `SLOT_UNAVAILABLE` |
| `one_truck_at_each_door` | `UNIQUE (dock_door_id) WHERE status = 'AT_DOOR'` (declared via `partialIndexes`) | `23505` → 409 `DOOR_OCCUPIED` |
| `ledger_journal_must_balance` | `CONSTRAINT TRIGGER AFTER INSERT ON ledger_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION assert_journal_balanced()`; sums DEBIT minus CREDIT per `event_id`; `RAISE ... USING ERRCODE = 'BP001'` | whole transaction rolls back → 500 `LEDGER_IMBALANCE` + error log |
| `*_append_only` | `BEFORE UPDATE OR DELETE ON ledger_entries` and `ON appointment_events FOR EACH ROW EXECUTE FUNCTION reject_mutation()` → `BP002` | 500 `IMMUTABLE_RECORD` |
| All `CHECK` constraints | written in SQL migrations (Prisma schema cannot express them) | `23514` → 422 `VALIDATION_FAILED` |
| Roles & grants | owner `baypulse_owner` runs migrations (`MIGRATE_DATABASE_URL`); app `baypulse_app` (`DATABASE_URL`) gets only `SELECT, INSERT` on `ledger_entries` and `appointment_events`, no `DELETE` on money tables, no `TRUNCATE` | defence in depth |

- **Migration workflow:** create raw-SQL objects with `prisma migrate dev --create-only`, then edit; review every later generated migration and delete any `DROP` of these objects; CI fails on drift (`prisma migrate diff --exit-code`).
- **3NF notes:** facility, carrier, operator, timestamps and amounts are never copied onto child rows (they derive through door, event and journal joins); balances are `SUM()` only. Deliberate state columns: `appointments.status` and `payments.status` (needed by exclusion/partial indexes and conditional-update guards; always written in the same transaction as their event or capture fields). `ends_at` and `period_end` are contractual facts frozen at booking/capture time, not derived values. `is_walk_in` is a typed fact because On-Time % filters on it.

## 5. Concurrency, Money & Time Rules
1. **Global lock order (5 tiers):** `organizations (carrier_org_id) → facilities → dock_doors (id ASC) → appointments → payments`; billing-only `subscriptions` come after `payments`. The order covers explicit `SELECT ... FOR UPDATE` and the implicit row lock of every `UPDATE`. Flows: book/walk-in = facility → chosen door; reschedule = facility (only if the date changes) → old + new doors ASC → appointment; move = both doors ASC → appointment; status changes, pallets, waiver = appointment; checkout = carrier org → new payment; capture = org (carrier or operator) → payment (→ subscription).
2. **Guarded transitions:** `UPDATE ... SET status = $to WHERE id = $id AND status = $from RETURNING id`; 0 rows → 409 `INVALID_STATE` with the current status. Time guards use DB `now()`: check-in `now() <= starts_at + grace` (else 409 `GRACE_PERIOD_ENDED`), no-show `now() >= starts_at + grace`. `AT_DOOR` relies on `one_truck_at_each_door`.
3. **`withTx(fn)`:** Prisma interactive transaction, READ COMMITTED, `timeout: 5000`, retried up to 3 times with 10-50 ms jitter on `40P01` (deadlock) or `40001` (serialization). SQLSTATE read through `pg-errors.ts`.
4. **Post-commit side effects only, fixed order:** DEL/UNLINK cache keys → PUBLISH events → enqueue BullMQ jobs → save idempotency `DONE` → respond. Dual-write gap: the 5-minute sweeper re-applies due no-shows; a missing PDF self-heals on download (202 + re-enqueue). Transactional outbox is the documented scale-up (would be table 12).
5. **Departure (8.1 A, 8.2 A):** `clockStart = max(checkedInAt, startsAt)`; `dwell = floor((departedAt - clockStart) / 60000)`; `blocks = floor(max(0, dwell - free_minutes) / 15)`; `detention = blocks × detention_block_paise`; `lumper = pallet_count × lumper_pallet_paise`. Journal on the `COMPLETED` event: DR `CARRIER_RECEIVABLE` / CR `LUMPER_REVENUE` (lumper); DR `DETENTION_EXPENSE` / CR `CARRIER_RECEIVABLE` (detention). Zero-amount lines are skipped; no lines means no journal.
6. **Fees:** no-show = DR `CARRIER_RECEIVABLE` / CR `NO_SHOW_REVENUE`; carrier cancel inside the window (including during grace) = DR `CARRIER_RECEIVABLE` / CR `LATE_CANCEL_REVENUE`; operator cancel never posts; waiver = exact reverse journal on a `FEE_WAIVED` event, at most once per appointment.
7. **Balance per (operator, carrier) pair** = `SUM(DEBIT - CREDIT)` of `CARRIER_RECEIVABLE` lines joined event → appointment → door → facility; positive = carrier owes, negative = carrier credit; cached as `bal:`; never stored.
8. **Anchor Appointment Rule:** a settlement checkout (`{ operatorOrgId }`) links `payments.appointment_id` to the carrier's most recent unsettled appointment at that operator (the newest appointment carrying a `CARRIER_RECEIVABLE` line); its `PAYMENT_CAPTURED` event and journal (DR `GATEWAY_CLEARING` / CR `CARRIER_RECEIVABLE`) post on that anchor. The receipt PDF itemizes every pair `CARRIER_RECEIVABLE` line after the last point where the running balance (`SUM() OVER (ORDER BY occurred_at, id)`) was zero or below.
9. **Walk-in (8.5):** starts at the current slot boundary in facility-local time and ends `slotCount × slot_minutes` later; it must satisfy `ends_at <= closes_at` on that local date, else 422 `OUTSIDE_OPERATING_HOURS`. Same locks, daily cap and exclusion as booking; writes `CONFIRMED` + `CHECKED_IN` events; `is_walk_in = true`; excluded from On-Time %.
10. **Booking guards:** slot-aligned; inside opening hours; `slotCount <= max_slots_per_booking`; `starts_at >= now() + 30 min` (else 422 `BOOKING_NOTICE_TOO_SHORT`); local date within horizon (7 Free / 30 Pro, else 422 `OUTSIDE_BOOKING_HORIZON`); daily cap counts `CONFIRMED`..`COMPLETED` starting inside the local day (409 `DAILY_CAP_REACHED`). Free plan: only the oldest facility and its first 4 active doors (`id ASC`) take new bookings. Reschedule allowed only before the late-cancel window opens (else 422 `INSIDE_LATE_CANCEL_WINDOW`).
11. **Checkout:** balance must be > 0 (else 409 `NOTHING_DUE`); the Razorpay order is created outside any transaction; the transaction locks the carrier org, re-sums (changed → 409 `BALANCE_CHANGED`), reuses an open `CREATED` checkout of the same amount, otherwise marks stale ones `EXPIRED` and inserts a new payment; job `payexp-{paymentId}` fires at +30 min.
12. **Capture (webhook):** resolve the owning org with an unlocked read, then lock org → payment; already `CAPTURED` → 200 no-op; amount or currency mismatch → security log, 200, nothing posted; `CREATED|EXPIRED → CAPTURED`. A late `EXPIRED → CAPTURED` after a newer checkout already paid posts its journal normally, so the extra money becomes carrier credit (negative balance), no special case. Subscription capture sets `period_start = greatest(now(), latest period_end of that org)` and `period_end = period_start + 30 days`; no ledger journal.

## 6. Redis Keyspace (`redis:7-alpine`, `maxmemory-policy noeviction`, `appendonly yes`)
| Key | Type | TTL | Written / invalidated |
|---|---|---|---|
| `rl:{carrierOrgId}:{operatorOrgId}` | ZSET | `PEXPIRE` 60 s | carrier on facility routes; limit 60/600 from the operator's `ent:` |
| `rl:{orgId}` | ZSET | 60 s | operator users (60/600); carrier non-facility routes (60) |
| `rl:ip:{ip}` | ZSET | 60 s | unauthenticated auth routes (20 per min) |
| `rl:user:{userId}` | ZSET | 60 s | org-less users: `PLATFORM_ADMIN` and onboarding users (60 per min) |
| `idem:{orgId}:{idempotencyKey}` | STRING JSON `{state, fingerprint, status, body}` | `IN_FLIGHT` via `SET NX PX 60000`; `DONE` 24 h | DEL on 5xx; fingerprint = SHA-256(method + route pattern + sorted-key JSON of params and body) |
| `avail:{facilityId}:{yyyy-mm-dd}:{DRY or REEFER}` | STRING JSON | 60 s | DEL after commit of book, walk-in, reschedule (both dates), cancel, no-show, door move; door/facility edit → `SCAN avail:{facilityId}:*` + `UNLINK` |
| `bal:{operatorOrgId}:{carrierOrgId}` | STRING (paise) | 300 s | DEL after commit of any journal for the pair |
| `ent:{orgId}` | STRING JSON `{type, status, plan, limits}` | 300 s | DEL on subscription capture/expiry, suspend/reactivate; read on every authed request (403 `ORG_SUSPENDED`) |
| `sse_ticket:{ticketId}` | STRING JSON `{userId, orgId, role, channel}` (full channel, e.g. `yard:{facilityId}`) | 30 s | `SET NX EX 30` by `POST /stream/ticket`; consumed once by `GETDEL` |
| `bb_session:{id}` | STRING userId | 900 s | Bull Board cookie session (`PLATFORM_ADMIN`) |
| `verify:{sha256(token)}` · `invite:{sha256(token)}` | STRING | 24 h · 7 d | consumed by `GETDEL` |
| `bull:{queue}:*` | BullMQ internal | job retention | worker connections use `maxRetriesPerRequest: null` |

- **Lua `slidingWindowLimit`** (`defineCommand`, 1 key; ARGV = windowMs, limit, member = fresh server-side UUIDv7 per call, never the client `X-Request-ID`, which a client could repeat to dodge counting): `now` from `redis.call('TIME')` → `ZREMRANGEBYSCORE key 0 now-window` → `used = ZCARD`; if `used >= limit`: `oldest = ZRANGE key 0 0 WITHSCORES`, `retry = window`, and only `if #oldest >= 2 then retry = math.max(1, tonumber(oldest[2]) + window - now) end`, return `{0, used, retry}`; else `ZADD key now member`, `PEXPIRE key window`, return `{1, used + 1, 0}`. Responses carry `RateLimit-Limit`, `RateLimit-Remaining`; 429 adds `Retry-After = ceil(retry / 1000)`. Redis down: idempotent/limited writes fail closed (503), availability reads fall back to Postgres (app client uses `enableOfflineQueue: false` + `commandTimeout`, so a dead Redis fails fast instead of hanging requests).
- **Pub/Sub** (one dedicated subscriber connection per process, ref-counted channels; payloads carry full current state, so duplicates are harmless): `yard:{facilityId}` → `appointment.created|status_changed|door_changed|rescheduled|pallets_updated`, `detention.started` · `availability:{facilityId}` → `availability.changed {date, doorType}` · `org:{orgId}` → `document.ready`, `payment.captured`, `appointment.status_changed`, `plan.changed`, `statement.ready`.

## 7. BullMQ Queues (job IDs never contain `:` and are never all digits)
| Queue | Jobs (deterministic `jobId`) | Retry / notes |
|---|---|---|
| `appointment-timers` | `reminder` (`remind-{apptId}-{startMs}`, starts_at - 2 h, skipped if past) · `no-show-check` (`noshow-{apptId}-{startMs}`, starts_at + grace) · `detention-alert` (`detention-{apptId}`, clockStart + free) | 5 attempts, exponential 2 s; timers re-read the row and act only if guards still hold |
| `billing-timers` | `payment-expiry` (`payexp-{paymentId}`) · `renewal-reminder` (`renew-{subscriptionId}`, period_end - 3 d) · `subscription-expiry` (`subexp-{subscriptionId}`, email + DEL `ent:`) | 5 attempts, exponential 2 s |
| `documents` | `gate-pass` (`gatepass-{eventId}`) · `receipt` (`receipt-{paymentId}`) · `statement` (`statement-{operatorId}-{carrierId}-{yyyymm}`) | concurrency 2; `removeOnComplete: true`, and the 202 self-heal calls `job.retry()` on a retained failed job (BullMQ ignores `add()` for an existing ID); S3 keys `gate-passes/{apptId}/{eventId}.pdf`, `receipts/{paymentId}.pdf`, `statements/{operatorId}/{carrierId}/{yyyy-mm}.pdf` |
| `emails` | `send` (template + data) | 5 attempts, exponential 2 s |
| `webhooks-out` | `deliver` (`whk-{eventId}`): `appointment.confirmed|checked_in|completed|no_show|cancelled`, `payment.captured` | 8 attempts, exponential 1 s (about 2 min), 10 s timeout, at-least-once |
| `maintenance` | `upsertJobScheduler`: `no-show-sweeper` every 300 000 ms; `monthly-statements` cron `0 2 1 * *` (`Asia/Kolkata`, Pro operators only) | 3 attempts |
| `dead-letter` | copy of payload + last error after the final attempt (worker `failed` hook) | no consumer; inspect and retry in Bull Board |
- **Worker shutdown:** `worker.close()` waits for active jobs, then `queue.close()`, Prisma and Redis disconnect. Stalled jobs (killed worker) are re-queued by BullMQ locks; deterministic S3 keys make retries overwrite safely.

## 8. API Contract (prefix `/api/v1` unless shown; envelope `{ success, data }` / `{ success: false, error: { code, message, details?, requestId } }`)
- **Middleware order (`app.ts`):** request-id → pino-http → helmet → cors → **`/api/v1/webhooks/razorpay` with `express.raw({ type: 'application/json' })`** → `express.json({ limit: '100kb' })` + cookie-parser → health/docs → `/admin/queues` → routers (`requireAuth → rateLimit → requireRole → requireFeature → idempotency → validate → controller`) → 404 → error handler.
- **Legend:** OA = OPERATOR_ADMIN, GC = GATE_CLERK, CD = CARRIER_DISPATCHER, PA = PLATFORM_ADMIN (read-only bypass of tenant scope on GET routes). RL: `ip` = 20/min, `org` = `rl:{orgId}` (org-less users fall back to `rl:user:{userId}`), `pair` = `rl:{carrier}:{operator}`. Cross-tenant IDs → 404, never 403.

| Method & path | Roles | Guards | Notes |
|---|---|---|---|
| `GET /health` | public | none | liveness: 200, no dependency checks |
| `GET /ready` | public | none | readiness: `SELECT 1` + Redis `PING` (1 s timeout); 503 while draining or degraded |
| `GET /api/openapi.json` · `GET /api/docs` | public | relaxed CSP on docs only | Scalar API reference |
| `POST /webhooks/razorpay` | public | raw body, HMAC-SHA256 `X-Razorpay-Signature` + `timingSafeEqual`, no RL | 400 on bad signature, otherwise 200 (duplicates absorbed) |
| `POST /admin/queue-session` → `GET /admin/queues/*` | PA | user RL; cookie `bb_session` (httpOnly, Secure, SameSite=Strict, Path=/admin/queues, 15 min) | Bull Board: inspect, retry, remove, DLQ |
| `POST /auth/register` · `/auth/verify-email` · `/auth/login` | public | ip | login returns access JWT (15 min) + sets `rt` cookie (httpOnly, Secure, SameSite=Strict, Path=/api/v1/auth, 7 d) |
| `POST /auth/refresh` · `/auth/logout` | `rt` cookie | ip | rotation; reuse of a replaced token revokes the family → 401 `REFRESH_TOKEN_REUSED` |
| `GET /auth/oauth/:provider/start` · `/callback` (`google`, `github`) | public | ip | PKCE + state cookies (10 min); link only provider-verified emails; callback sets `rt`, 302 to SPA (no tokens in URLs) |
| `GET /me` · `POST /organizations` · `POST /invitations/accept` | any authed (onboarding allowed) | org | creating an org makes the creator OA (operator) or CD (carrier) |
| `POST /invitations` · `GET /team` · `DELETE /team/:userId` | OA, CD (own org) | org | invited role must match org type; removal detaches the user (history stays) |
| `GET /admin/organizations` · `PATCH /admin/organizations/:id` | PA | user RL | suspend/reactivate → DEL `ent:{id}` |
| `GET, POST /facilities` · `PATCH /facilities/:fid` | OA (GET also GC, PA) | org; plan limit in service | 402 `PLAN_LIMIT_REACHED`; config change → UNLINK `avail:{fid}:*` |
| `GET, POST /facilities/:fid/doors` · `PATCH .../doors/:doorId` | OA (GET also GC, PA) | org; active-door limit | rename, activate, deactivate |
| `GET /facilities/lookup?code=` | CD | org | booking-code lookup; 404 if unknown or suspended |
| `GET /facilities/:fid/availability?date&doorType` | CD, OA, GC, PA | pair (CD) / org | cache-aside `avail:`; free-door counts only, never carrier names |
| `GET /facilities/:fid/board?date` | OA, GC, PA | org | Live Yard Board snapshot (doors, tiles, yard queue, detention flags) |
| `GET /carriers?q=` | OA, GC | org | walk-in carrier search (min 3 chars) |
| `POST /facilities/:fid/appointments` | CD | pair, **Idempotency-Key** | atomic booking → 201 |
| `POST /facilities/:fid/walk-ins` | OA, GC | org, **Idempotency-Key** | rule 5.9 |
| `GET /appointments` · `/appointments/:id` · `/appointments/:id/events` | CD (own), OA, GC, PA | org | keyset pagination |
| `POST /appointments/:id/reschedule` | CD | pair, **Idempotency-Key** | rule 5.10 |
| `POST /appointments/:id/cancel` | CD, OA | org | CD inside window → late fee; OA never charges |
| `POST /appointments/:id/{check-in, at-door, complete, move}` · `PATCH /appointments/:id/pallets` | OA, GC | org | guarded transitions; `complete` posts the netting journal |
| `POST /appointments/:id/waive-fee` | OA | org | compensating journal, once |
| `GET /appointments/:id/gate-pass` | CD (own), OA, GC | org | 200 `{ url }` presigned 900 s, or 202 `{ status: 'GENERATING' }` |
| `GET /balances` · `GET /ledger?carrierOrgId&from&to` | CD (per operator), OA | org | `bal:` cache; ledger keyset-paginated |
| `GET /statements?counterpartyOrgId&month` | OA, CD | org | presigned download; generation is Pro-only, past statements stay downloadable |
| `POST /payments/checkout` | CD | org, **Idempotency-Key** | `{ operatorOrgId }` → `{ paymentId, orderId, amountPaise, keyId }` (rule 5.11) |
| `GET /payments` · `GET /payments/:id/receipt` | CD, OA | org | receipt: 200 presigned or 202 |
| `POST /billing/checkout` · `GET /billing/subscription` | OA | org, **Idempotency-Key** on POST | Pro = 299900 paise per 30 days |
| `PUT, DELETE /webhook-endpoint` | OA | org, `requireFeature('outboundWebhooks')` (402 `PRO_PLAN_REQUIRED`) | PUT validates the URL (SSRF guard) and returns a new secret once |
| `POST /stream/ticket` | any authed | org | `{ channel: 'yard' or 'availability' or 'org', facilityId? }` → `{ ticket, expiresIn: 30 }` after tenant check |
| `GET /stream/facilities/:fid` · `/stream/availability/:fid` · `/stream/org` (`?ticket=`) | ticket holder | `GETDEL`, channel must match route | `text/event-stream`, `: keep-alive` every 25 s, `retry: 3000` on drain |
- **Error codes:** 400 `VALIDATION_FAILED` · 401 `UNAUTHENTICATED`, `REFRESH_TOKEN_REUSED` · 402 `PRO_PLAN_REQUIRED`, `PLAN_LIMIT_REACHED` · 403 `FORBIDDEN`, `ORG_SUSPENDED` · 404 `NOT_FOUND` · 409 `SLOT_UNAVAILABLE`, `DOOR_OCCUPIED`, `INVALID_STATE`, `GRACE_PERIOD_ENDED`, `DAILY_CAP_REACHED`, `REQUEST_IN_PROGRESS`, `NOTHING_DUE`, `BALANCE_CHANGED` · 413 `PAYLOAD_TOO_LARGE` · 422 `IDEMPOTENCY_KEY_REUSED`, `OUTSIDE_BOOKING_HORIZON`, `OUTSIDE_OPERATING_HOURS`, `BOOKING_NOTICE_TOO_SHORT`, `INSIDE_LATE_CANCEL_WINDOW` · 429 `RATE_LIMITED` · 500 `LEDGER_IMBALANCE`, `IMMUTABLE_RECORD`, `INTERNAL` · 503 `DEPENDENCY_UNAVAILABLE`.

## 9. Security & Lifecycle Locks
- **SSE auth (no JWT in URLs):** `POST /stream/ticket` (Bearer) stores a 256-bit opaque `sse_ticket:{ticketId}` for 30 s; the stream route consumes it with `GETDEL`, so it is single-use. `useEventStream.ts` reconnects by fetching a fresh ticket, reloading the REST snapshot, then applying events.
- **Outbound webhook SSRF guard (Pro):** `https://` required in production (`http://localhost` only in dev/test); at delivery the `webhooks-out` worker resolves DNS (`lookup(host, { all: true })`), rejects any address in `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `fc00::/7` (plus `0.0.0.0/8`, `100.64.0.0/10`, `fe80::/10`, IPv4-mapped IPv6 unwrapped) via `net.BlockList`, connects to the vetted IP (no DNS rebinding), follows no redirects, 10 s timeout. Headers: `X-BayPulse-Event-Id`, `X-BayPulse-Timestamp`, `X-BayPulse-Signature: sha256=HMAC(secret, timestamp + "." + rawBody)`.
- **BigInt JSON (both bounds):** `src/shared/bigint-json.ts`, imported first by `server.ts` and `worker.ts`: `BigInt.prototype.toJSON = function () { return this >= BigInt(Number.MIN_SAFE_INTEGER) && this <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(this) : this.toString(); }` (negative carrier credits serialize safely).
- **Auth:** constant-time login (verify against a dummy hash when the user is missing); OAuth links only provider-verified emails; role/org changes reach tokens within the 15-min access TTL, suspension applies on the next request via `ent:`; frontend refresh is single-flight.
- **Headers & input:** helmet defaults (CSP relaxed only on `/api/docs`; Caddy CSP allows `checkout.razorpay.com`), CORS allowlist `CORS_ORIGINS`, Zod `.strict()` bodies, `X-Request-ID` accepted if `^[A-Za-z0-9-]{8,64}$` else UUIDv7, propagated into job data and logs.
- **Graceful shutdown (SIGTERM/SIGINT):** `/ready` → 503 → stop accepting connections → send `retry: 3000` and close SSE streams → drain in-flight requests (25 s) → close Prisma, Redis, subscriber → exit 0 (hard exit 1 at 30 s). Compose `init: true`; Kubernetes `preStop: sleep 5`, `terminationGracePeriodSeconds: 40`.
- **Env (`src/config/env.ts`):** `NODE_ENV, PORT, APP_ORIGIN, CORS_ORIGINS, DATABASE_URL, MIGRATE_DATABASE_URL, REDIS_URL, JWT_ACCESS_SECRET, WEBHOOK_SECRET_ENC_KEY, GOOGLE_CLIENT_ID/SECRET, GITHUB_CLIENT_ID/SECRET, RAZORPAY_KEY_ID/KEY_SECRET/WEBHOOK_SECRET, AWS_REGION, AWS_ENDPOINT_URL, AWS_ACCESS_KEY_ID/SECRET_ACCESS_KEY, S3_BUCKET=baypulse-documents, SMTP_HOST/PORT/USER/PASS, MAIL_FROM, LOG_LEVEL`.

## 10. UI/UX Tokens (UI/UX Pro Max: Swiss-minimal, data-dense control room; density 9/10, motion 2/10)
| Token | Light | Dark | Use (WCAG contrast verified) |
|---|---|---|---|
| `--bg` / `--surface` / `--surface-2` | `#F1F5F9` / `#F8FAFC` / `#E2E8F0` | `#0B0F17` / `#111827` / `#1F2937` | canvas / cards, tables, board lanes / hover, subtle fill |
| `--border` / `--border-input` | `#E2E8F0` / `#7C8BA0` | `#1F2937` / `#5B6B82` | 1 px dividers / control outlines (3.3:1) |
| `--fg` / `--fg-muted` / `--fg-subtle` | `#0F172A` / `#475569` / `#64748B` | `#E2E8F0` / `#94A3B8` / `#7C8BA1` | text 16.3:1 · 6.9:1 · 4.6:1 (dark 15.6 · 6.9 · 5.1) |
| `--primary` / `--on-primary` / `--primary-hover` | `#0F766E` / `#F8FAFC` / `#115E59` | `#2DD4BF` / `#042F2E` / `#5EEAD4` | actions, links, now-line; button text 5.2:1 (dark 7.8:1) |
| `--ring` | `#0F766E` | `#2DD4BF` | 2 px focus ring, 2 px offset, every interactive element |

| Status semantic | Applies to | Hue | Light fg / bg / border | Dark fg | Icon (lucide) |
|---|---|---|---|---|---|
| info | `CONFIRMED` "Scheduled", payment `CREATED` "Awaiting payment" | blue | `#1E40AF` / `#DBEAFE` / `#BFDBFE` | `#93C5FD` | CalendarClock, Clock |
| yard | `CHECKED_IN` "In yard" | violet | `#5B21B6` / `#EDE9FE` / `#DDD6FE` | `#C4B5FD` | Truck |
| active | `AT_DOOR` "At door" | teal | `#115E59` / `#CCFBF1` / `#99F6E4` | `#5EEAD4` | Warehouse |
| warning | derived "Detention" (+ live minute counter) | amber | `#92400E` / `#FEF3C7` / `#FDE68A` | `#FCD34D` | Timer |
| neutral | `COMPLETED` "Departed", payment `EXPIRED`, door `DRY` | slate | `#334155` / `#E2E8F0` / `#CBD5E1` | `#CBD5E1` | CircleCheck, CircleSlash, Package |
| void | `CANCELLED` (dashed border, 60% tile opacity) | slate | `#475569` / `#F1F5F9` / `#CBD5E1` | `#94A3B8` | CircleX |
| danger | `NO_SHOW`, failed payment attempt | rose | `#9F1239` / `#FFE4E6` / `#FECDD3` | `#FDA4AF` | OctagonAlert |
| success | payment `CAPTURED` "Paid", carrier credit amounts | emerald | `#065F46` / `#D1FAE5` / `#A7F3D0` | `#6EE7B7` | BadgeCheck |
| cold | door `REEFER` | sky | `#075985` / `#E0F2FE` / `#BAE6FD` | `#7DD3FC` | Snowflake |
- **Badges** always show icon + text label (never color alone). Dark badge background = `color-mix(in oklab, <hue-400> 14%, var(--surface))`, border at 30%. Verified contrast: light badges at least 6.3:1, dark at least 7.7:1.
- **Typography:** self-hosted `@fontsource-variable/inter` (UI, body) + `@fontsource-variable/jetbrains-mono` (IDs, booking codes, door codes, load references, gateway IDs, event timestamps). Scale (px/line-height): 12/16 labels (minimum), 13/18 board tiles and table meta, 14/21 body and tables (base), 16/24 inputs and reading text, 18/26 · 20/28 · 24/32 headings (weight 600); weights 400/500/600.
- **Numbers:** `tabular-nums` on all money, counts, times, durations and percentages; money right-aligned, formatted only at render from integer paise with `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`; credits shown with a minus sign in the success color.
- **Theme:** `light | dark | system` in `localStorage.theme`; an inline pre-paint script in `web/index.html` sets `.dark` and `color-scheme` before first paint (zero FOUC); Tailwind v4 `@custom-variant dark (&:where(.dark, .dark *))` + `@theme inline` token mapping.
- **Layout & motion:** 4 px grid (4/8/12/16/24/32); radius 6 px controls, 8 px cards; 1 px borders, shadows only on menus; motion 120-200 ms ease-out, disabled under `prefers-reduced-motion`; lucide icons 16/20 px, 1.75 stroke.
- **Live Yard Board:** sticky door column (code + DRY/REEFER chip), facility-local hour axis, `--primary` now-line, keyboard-focusable tiles with tooltips, header `Live · updated 3 s ago`, `Reconnecting...` banner and stale styling when SSE drops.
- **Banned:** neon or purple/pink gradients, glassmorphism, decorative blobs, rainbow badges, emoji icons, pure `#FFFFFF` / `#000000`.

## 11. Infrastructure ($0)
| Local service (Docker Compose) | Image | Port | Purpose |
|---|---|---|---|
| postgres | `postgres:17-alpine` | 5432 | `baypulse` + `baypulse_test` databases |
| redis | `redis:7-alpine` (`--appendonly yes --maxmemory 128mb --maxmemory-policy noeviction`) | 6379 | cache, limiter, idempotency, Pub/Sub, BullMQ |
| mailpit | `axllent/mailpit` | 8025 UI / 1025 SMTP | email capture |
| floci | `floci/floci:latest` | 4566 | local S3 (`AWS_ENDPOINT_URL=http://localhost:4566`); CI uses the same image |
| dozzle | `amir20/dozzle:latest` | 8080 | live container logs and memory |
| api · worker (profile `app`, `init: true`, hosts overridden to service names) | `Dockerfile` targets (`node:24-alpine`, non-root, multi-stage) | 4000 · none | `/health` + `/ready` healthchecks; Bull Board at `:4000/admin/queues`; Vite dev on 5173 proxies `/api` |

| Production concern | Locked choice |
|---|---|
| Compute | AWS EC2 `t3.micro` (1 GiB, Ubuntu 24.04, 20 GB gp3, 1 GiB swap) running Compose: caddy + api + worker + redis |
| Database | Neon Free (Postgres 17): pooled URL for the app role, direct URL for migrations |
| Edge/TLS | Caddy 2 automatic HTTPS on a free DuckDNS hostname; serves `web/dist`, proxies `/api`, `/admin/queues`, `/health`, `/ready` (`flush_interval -1` for SSE) |
| Files · email · payments | S3 `baypulse-documents` (private) or Cloudflare R2 via `AWS_ENDPOINT_URL` · Resend free SMTP · Razorpay Test Mode webhook to `https://<host>/api/v1/webhooks/razorpay` |
| CI/CD | GitHub Actions: lint, typecheck, Vitest with service containers (postgres, redis, floci) → image to GHCR → SSH deploy (`docker compose pull && docker compose up -d`) |
| AWS plan (verified) | Accounts opened on or after 2025-07-15: Free plan = $100 sign-up credits + up to $100 more for onboarding activities (launching EC2 and creating an AWS Budget both count); the plan ends after 6 months or when credits run out, whichever is first (then upgrade to Paid within 90 days or the account closes; unused credits expire 12 months after sign-up). `t3.micro` is Free-plan eligible (also `t3.small`, `t4g.micro`, `t4g.small`, `c7i-flex.large`, `m7i-flex.large`). Instance + gp3 + public IPv4 is about $14/month, drawn from credits, so $0 out of pocket inside the window. The deploy guide creates a `$1` AWS Budget alert first. Older accounts keep the legacy 12-month 750 h/month `t2.micro`/`t3.micro` tier. |
| Observability | Dozzle (local), Bull Board, Scalar, ChartDB ERD (chartdb.io import query), `autocannon` p95/p99 in `bench/` |
| Kubernetes (local cluster) | local `kind` (minikube alternative), Kustomize base + overlay; Gateway API via Envoy Gateway (ingress-nginx was retired in March 2026) with SSE `HTTPRoute` `timeouts.request: 0s`; metrics-server + HPA (api 2-4 replicas, CPU 70%), PDB `minAvailable: 1`, migrations as a `Job`; Headlamp + `k9s`; `kubeconform` in CI |
