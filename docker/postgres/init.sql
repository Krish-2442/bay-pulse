-- Runs once, on the first boot of an empty data volume, as the postgres superuser.
-- Local development credentials only; production roles are provisioned on the managed database.

CREATE ROLE baypulse_owner LOGIN CREATEDB PASSWORD 'baypulse_owner_local';
CREATE ROLE baypulse_app LOGIN PASSWORD 'baypulse_app_local';

-- Server-side bounds for every API session: a blocked lock wait or runaway query is cancelled by
-- PostgreSQL itself, even when the client has already given up and the connection sits in a pool.
ALTER ROLE baypulse_app SET lock_timeout = '3s';
ALTER ROLE baypulse_app SET statement_timeout = '5s';
ALTER ROLE baypulse_app SET idle_in_transaction_session_timeout = '15s';

CREATE DATABASE baypulse OWNER baypulse_owner;
CREATE DATABASE baypulse_test OWNER baypulse_owner;
-- Prisma Migrate wipes and replays migrations here to detect drift; never the real database.
CREATE DATABASE baypulse_shadow OWNER baypulse_owner;

REVOKE ALL ON DATABASE baypulse, baypulse_test, baypulse_shadow FROM PUBLIC;
GRANT CONNECT ON DATABASE baypulse, baypulse_test TO baypulse_app;

-- Table-level grants live in the migrations, next to the tables they protect.
\connect baypulse
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO baypulse_app;

\connect baypulse_test
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO baypulse_app;
