-- CreateExtension
-- btree_gist lets one GiST index combine equality on a uuid with range overlap (EXCLUDE below).
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- CreateEnum
CREATE TYPE "org_type" AS ENUM ('OPERATOR', 'CARRIER');

-- CreateEnum
CREATE TYPE "org_status" AS ENUM ('ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "user_role" AS ENUM ('OPERATOR_ADMIN', 'GATE_CLERK', 'CARRIER_DISPATCHER', 'PLATFORM_ADMIN');

-- CreateEnum
CREATE TYPE "oauth_provider" AS ENUM ('GOOGLE', 'GITHUB');

-- CreateEnum
CREATE TYPE "plan_code" AS ENUM ('PRO');

-- CreateEnum
CREATE TYPE "door_type" AS ENUM ('DRY', 'REEFER');

-- CreateEnum
CREATE TYPE "appointment_status" AS ENUM ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR', 'COMPLETED', 'CANCELLED', 'NO_SHOW');

-- CreateEnum
CREATE TYPE "appointment_event_type" AS ENUM ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR', 'COMPLETED', 'CANCELLED', 'NO_SHOW', 'RESCHEDULED', 'DOOR_CHANGED', 'PALLETS_UPDATED', 'PAYMENT_CAPTURED', 'FEE_WAIVED');

-- CreateEnum
CREATE TYPE "ledger_account" AS ENUM ('CARRIER_RECEIVABLE', 'LUMPER_REVENUE', 'DETENTION_EXPENSE', 'NO_SHOW_REVENUE', 'LATE_CANCEL_REVENUE', 'GATEWAY_CLEARING');

-- CreateEnum
CREATE TYPE "entry_direction" AS ENUM ('DEBIT', 'CREDIT');

-- CreateEnum
CREATE TYPE "payment_status" AS ENUM ('CREATED', 'CAPTURED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "payment_method" AS ENUM ('UPI', 'CARD', 'OTHER');

-- CreateTable
CREATE TABLE "organizations" (
    "id" UUID NOT NULL,
    "type" "org_type" NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "status" "org_status" NOT NULL DEFAULT 'ACTIVE',
    "webhook_url" TEXT,
    "webhook_secret_enc" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "organization_id" UUID,
    "email" VARCHAR(254) NOT NULL,
    "password_hash" TEXT,
    "display_name" VARCHAR(80) NOT NULL,
    "role" "user_role",
    "email_verified_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_accounts" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "provider" "oauth_provider" NOT NULL,
    "provider_user_id" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT "oauth_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "family_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "replaced_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "plan" "plan_code" NOT NULL,
    "period_start" TIMESTAMPTZ(3),
    "period_end" TIMESTAMPTZ(3),

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "facilities" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "timezone" VARCHAR(64) NOT NULL,
    "booking_code" CHAR(9) NOT NULL,
    "opens_at" TIME(0) NOT NULL,
    "closes_at" TIME(0) NOT NULL,
    "slot_minutes" SMALLINT NOT NULL,
    "max_slots_per_booking" SMALLINT NOT NULL,
    "grace_minutes" SMALLINT NOT NULL,
    "free_minutes" SMALLINT NOT NULL,
    "late_cancel_window_minutes" SMALLINT NOT NULL,
    "max_daily_appointments" SMALLINT NOT NULL,
    "detention_block_paise" INTEGER NOT NULL,
    "lumper_pallet_paise" INTEGER NOT NULL,
    "no_show_fee_paise" INTEGER NOT NULL,
    "late_cancel_fee_paise" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT "facilities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dock_doors" (
    "id" UUID NOT NULL,
    "facility_id" UUID NOT NULL,
    "code" VARCHAR(10) NOT NULL,
    "door_type" "door_type" NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "dock_doors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointments" (
    "id" UUID NOT NULL,
    "dock_door_id" UUID NOT NULL,
    "carrier_org_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "pallet_count" SMALLINT NOT NULL,
    "load_reference" VARCHAR(40) NOT NULL,
    "status" "appointment_status" NOT NULL DEFAULT 'CONFIRMED',
    "is_walk_in" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_events" (
    "id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "event_type" "appointment_event_type" NOT NULL,
    "actor_user_id" UUID,
    "payment_id" UUID,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT transaction_timestamp(),
    "details" JSONB,

    CONSTRAINT "appointment_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_entries" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "account" "ledger_account" NOT NULL,
    "direction" "entry_direction" NOT NULL,
    "amount_paise" INTEGER NOT NULL,

    CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "appointment_id" UUID,
    "subscription_id" UUID,
    "amount_paise" INTEGER NOT NULL,
    "status" "payment_status" NOT NULL DEFAULT 'CREATED',
    "method" "payment_method",
    "gateway_order_id" VARCHAR(40) NOT NULL,
    "gateway_payment_id" VARCHAR(40),
    "captured_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "users_organization_id_idx" ON "users"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_accounts_provider_provider_user_id_key" ON "oauth_accounts"("provider", "provider_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_accounts_user_id_provider_key" ON "oauth_accounts"("user_id", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_replaced_by_id_key" ON "refresh_tokens"("replaced_by_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens"("family_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "subscriptions_organization_id_period_end_idx" ON "subscriptions"("organization_id", "period_end");

-- CreateIndex
CREATE UNIQUE INDEX "facilities_booking_code_key" ON "facilities"("booking_code");

-- CreateIndex
CREATE INDEX "facilities_organization_id_created_at_idx" ON "facilities"("organization_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "dock_doors_facility_id_code_key" ON "dock_doors"("facility_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "one_truck_at_each_door" ON "appointments"("dock_door_id") WHERE (status = 'AT_DOOR'::appointment_status);

-- CreateIndex
CREATE INDEX "appointments_dock_door_id_starts_at_idx" ON "appointments"("dock_door_id", "starts_at");

-- CreateIndex
CREATE INDEX "appointments_carrier_org_id_status_starts_at_idx" ON "appointments"("carrier_org_id", "status", "starts_at");

-- CreateIndex
CREATE INDEX "appointments_confirmed_starts_at_idx" ON "appointments"("starts_at") WHERE (status = 'CONFIRMED'::appointment_status);

-- CreateIndex
CREATE UNIQUE INDEX "appointment_events_payment_id_key" ON "appointment_events"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "appointment_events_lifecycle_once" ON "appointment_events"("appointment_id", "event_type") WHERE (event_type = ANY (ARRAY['CONFIRMED'::appointment_event_type, 'CHECKED_IN'::appointment_event_type, 'AT_DOOR'::appointment_event_type, 'COMPLETED'::appointment_event_type, 'CANCELLED'::appointment_event_type, 'NO_SHOW'::appointment_event_type, 'FEE_WAIVED'::appointment_event_type]));

-- CreateIndex
CREATE INDEX "appointment_events_appointment_id_occurred_at_idx" ON "appointment_events"("appointment_id", "occurred_at");

-- CreateIndex
CREATE INDEX "ledger_entries_event_id_idx" ON "ledger_entries"("event_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_subscription_id_key" ON "payments"("subscription_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_gateway_order_id_key" ON "payments"("gateway_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_gateway_payment_id_key" ON "payments"("gateway_payment_id");

-- CreateIndex
CREATE INDEX "payments_appointment_id_idx" ON "payments"("appointment_id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_accounts" ADD CONSTRAINT "oauth_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_replaced_by_id_fkey" FOREIGN KEY ("replaced_by_id") REFERENCES "refresh_tokens"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "facilities" ADD CONSTRAINT "facilities_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dock_doors" ADD CONSTRAINT "dock_doors_facility_id_fkey" FOREIGN KEY ("facility_id") REFERENCES "facilities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_dock_door_id_fkey" FOREIGN KEY ("dock_door_id") REFERENCES "dock_doors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_carrier_org_id_fkey" FOREIGN KEY ("carrier_org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_events" ADD CONSTRAINT "appointment_events_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_events" ADD CONSTRAINT "appointment_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_events" ADD CONSTRAINT "appointment_events_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "appointment_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is hand-written. The Prisma schema cannot express CHECK or EXCLUDE
-- constraints, triggers or grants, and Prisma Migrate leaves these objects alone when diffing.
-- Review every future generated migration for accidental DROPs of them.

-- AddCheckConstraints
ALTER TABLE "organizations"
    ADD CONSTRAINT "organizations_webhook_pair_check" CHECK (num_nonnulls(webhook_url, webhook_secret_enc) IN (0, 2)),
    ADD CONSTRAINT "organizations_webhook_operator_only_check" CHECK (type = 'OPERATOR' OR webhook_url IS NULL);

-- AddCheckConstraints
-- An org-less user is either onboarding (no role yet) or a platform admin; members always carry a role.
ALTER TABLE "users"
    ADD CONSTRAINT "users_email_lowercase_check" CHECK (email = lower(email)),
    ADD CONSTRAINT "users_org_role_check" CHECK ((organization_id IS NULL) = (role IS NULL OR role = 'PLATFORM_ADMIN'));

-- AddCheckConstraints
ALTER TABLE "refresh_tokens"
    ADD CONSTRAINT "refresh_tokens_token_hash_hex_check" CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "refresh_tokens_replacement_revoked_check" CHECK (replaced_by_id IS NULL OR revoked_at IS NOT NULL);

-- AddCheckConstraints
-- Pending checkouts have no period yet; paid periods of one organization never overlap.
ALTER TABLE "subscriptions"
    ADD CONSTRAINT "subscriptions_period_pair_check" CHECK (num_nonnulls(period_start, period_end) IN (0, 2)),
    ADD CONSTRAINT "subscriptions_period_order_check" CHECK (period_end > period_start),
    ADD CONSTRAINT "subscriptions_no_overlap_per_org"
        EXCLUDE USING gist (organization_id WITH =, tstzrange(period_start, period_end, '[)') WITH &&)
        WHERE (period_start IS NOT NULL);

-- AddCheckConstraints
-- NULLIF keeps the grid check from dividing by zero; facilities_slot_minutes_check reports bad lengths.
ALTER TABLE "facilities"
    ADD CONSTRAINT "facilities_booking_code_format_check" CHECK (booking_code ~ '^[A-Z0-9]{4}-[A-Z0-9]{4}$'),
    ADD CONSTRAINT "facilities_slot_minutes_check" CHECK (slot_minutes IN (15, 30, 60)),
    ADD CONSTRAINT "facilities_max_slots_per_booking_check" CHECK (max_slots_per_booking BETWEEN 1 AND 8),
    ADD CONSTRAINT "facilities_grace_minutes_check" CHECK (grace_minutes BETWEEN 0 AND 120),
    ADD CONSTRAINT "facilities_free_minutes_check" CHECK (free_minutes BETWEEN 0 AND 1440),
    ADD CONSTRAINT "facilities_late_cancel_window_check" CHECK (late_cancel_window_minutes BETWEEN 0 AND 2880),
    ADD CONSTRAINT "facilities_max_daily_appointments_check" CHECK (max_daily_appointments BETWEEN 1 AND 2000),
    ADD CONSTRAINT "facilities_fees_non_negative_check" CHECK (
        detention_block_paise >= 0
        AND lumper_pallet_paise >= 0
        AND no_show_fee_paise >= 0
        AND late_cancel_fee_paise >= 0
    ),
    ADD CONSTRAINT "facilities_operating_hours_check" CHECK (closes_at > opens_at),
    ADD CONSTRAINT "facilities_slot_grid_check" CHECK (
        EXTRACT(SECOND FROM opens_at) = 0
        AND EXTRACT(SECOND FROM closes_at) = 0
        AND EXTRACT(EPOCH FROM closes_at - opens_at)::integer % NULLIF(slot_minutes * 60, 0) = 0
    );

-- AddCheckConstraints
ALTER TABLE "dock_doors"
    ADD CONSTRAINT "dock_doors_code_format_check" CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,9}$');

-- AddCheckConstraints
-- Two live bookings never share a door at any instant; '[)' lets back-to-back slots touch.
-- The time-order check runs first, so an empty or inverted range can never slip past the EXCLUDE.
ALTER TABLE "appointments"
    ADD CONSTRAINT "appointments_time_order_check" CHECK (ends_at > starts_at),
    ADD CONSTRAINT "appointments_pallet_count_check" CHECK (pallet_count BETWEEN 1 AND 99),
    ADD CONSTRAINT "appointments_no_overlap_per_door"
        EXCLUDE USING gist (dock_door_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
        WHERE (status IN ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR'));

-- AddCheckConstraints
ALTER TABLE "appointment_events"
    ADD CONSTRAINT "appointment_events_payment_link_check" CHECK ((event_type = 'PAYMENT_CAPTURED') = (payment_id IS NOT NULL));

-- AddCheckConstraints
ALTER TABLE "ledger_entries"
    ADD CONSTRAINT "ledger_entries_amount_positive_check" CHECK (amount_paise > 0);

-- AddCheckConstraints
ALTER TABLE "payments"
    ADD CONSTRAINT "payments_anchor_check" CHECK (num_nonnulls(appointment_id, subscription_id) = 1),
    ADD CONSTRAINT "payments_amount_positive_check" CHECK (amount_paise > 0),
    ADD CONSTRAINT "payments_capture_status_check" CHECK ((status = 'CAPTURED') = (gateway_payment_id IS NOT NULL)),
    ADD CONSTRAINT "payments_capture_fields_check" CHECK (num_nonnulls(gateway_payment_id, method, captured_at) IN (0, 3));

-- CreateFunction
CREATE FUNCTION assert_journal_balanced() RETURNS trigger
    LANGUAGE plpgsql
AS $$
DECLARE
    imbalance bigint;
BEGIN
    SELECT COALESCE(SUM(CASE direction WHEN 'DEBIT' THEN amount_paise ELSE -amount_paise END), 0)
      INTO imbalance
      FROM ledger_entries
     WHERE event_id = NEW.event_id;

    IF imbalance <> 0 THEN
        RAISE EXCEPTION 'journal % is unbalanced by % paise', NEW.event_id, imbalance
            USING ERRCODE = 'BP001';
    END IF;

    RETURN NULL;
END;
$$;

-- CreateTrigger
-- Deferred to COMMIT, so one journal may be posted across several statements of a transaction.
CREATE CONSTRAINT TRIGGER ledger_journal_must_balance
    AFTER INSERT ON ledger_entries
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION assert_journal_balanced();

-- CreateFunction
CREATE FUNCTION reject_mutation() RETURNS trigger
    LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION '% on % is not allowed: the table is append-only', TG_OP, TG_TABLE_NAME
        USING ERRCODE = 'BP002';
END;
$$;

-- CreateTrigger
CREATE TRIGGER ledger_entries_append_only
    BEFORE UPDATE OR DELETE ON ledger_entries
    FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- CreateTrigger
-- Row triggers never fire for TRUNCATE, so it needs its own statement-level guard.
CREATE TRIGGER ledger_entries_no_truncate
    BEFORE TRUNCATE ON ledger_entries
    FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();

-- CreateTrigger
CREATE TRIGGER appointment_events_append_only
    BEFORE UPDATE OR DELETE ON appointment_events
    FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- CreateTrigger
CREATE TRIGGER appointment_events_no_truncate
    BEFORE TRUNCATE ON appointment_events
    FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();

-- GrantPrivileges
-- The API role never deletes or truncates, writes the audit tables append-only, and may change
-- only the lifecycle columns of money and booking rows. FOR UPDATE needs UPDATE on one column.
GRANT USAGE ON SCHEMA public TO baypulse_app;

GRANT SELECT, INSERT, UPDATE ON organizations, users, refresh_tokens, facilities, dock_doors TO baypulse_app;

GRANT SELECT, INSERT ON oauth_accounts, subscriptions, appointments, payments, appointment_events, ledger_entries TO baypulse_app;

GRANT UPDATE (period_start, period_end) ON subscriptions TO baypulse_app;

GRANT UPDATE (dock_door_id, starts_at, ends_at, pallet_count, status) ON appointments TO baypulse_app;

GRANT UPDATE (status, method, gateway_payment_id, captured_at) ON payments TO baypulse_app;
