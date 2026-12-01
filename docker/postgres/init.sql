-- Runs once, on the first boot of an empty data volume, as the postgres superuser.
-- Local development credentials only; production roles are provisioned on the managed database.

CREATE ROLE baypulse_owner LOGIN CREATEDB PASSWORD 'baypulse_owner_local';
CREATE ROLE baypulse_app LOGIN PASSWORD 'baypulse_app_local';

CREATE DATABASE baypulse OWNER baypulse_owner;
CREATE DATABASE baypulse_test OWNER baypulse_owner;

REVOKE ALL ON DATABASE baypulse, baypulse_test FROM PUBLIC;
GRANT CONNECT ON DATABASE baypulse, baypulse_test TO baypulse_app;

-- Table-level grants live in the migrations, next to the tables they protect.
\connect baypulse
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO baypulse_app;

\connect baypulse_test
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO baypulse_app;
