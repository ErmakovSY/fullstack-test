-- Postgres bootstrap for the Fena Orders stack.
--
-- Runs once, as the superuser, when the postgres container starts with an empty data
-- directory (/docker-entrypoint-initdb.d). scripts/native-infra.mjs applies the same file
-- to a natively installed Postgres in no-Docker mode, so every statement is idempotent.
--
-- Creates:
--   role fena (password fena, CREATEDB so test workers can clone per-worker databases)
--   fena_dev            development database
--   fena_test           integration test database
--   fena_test_template  migrated once per test run, cloned with CREATE DATABASE ... TEMPLATE
--
-- Credentials are for local development only.

\set ON_ERROR_STOP on

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'fena') THEN
    CREATE ROLE fena LOGIN PASSWORD 'fena' CREATEDB;
  ELSE
    ALTER ROLE fena LOGIN PASSWORD 'fena' CREATEDB;
  END IF;
END
$$;

SELECT 'CREATE DATABASE fena_dev OWNER fena ENCODING ''UTF8'' TEMPLATE template0'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'fena_dev')\gexec

SELECT 'CREATE DATABASE fena_test OWNER fena ENCODING ''UTF8'' TEMPLATE template0'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'fena_test')\gexec

SELECT 'CREATE DATABASE fena_test_template OWNER fena ENCODING ''UTF8'' TEMPLATE template0'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'fena_test_template')\gexec

-- Mark the template so the fena role (not a superuser) may clone it.
ALTER DATABASE fena_test_template IS_TEMPLATE true;
