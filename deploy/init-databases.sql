-- First start of the single PostgreSQL server (compose.yml, deploy/compose.production.yml):
-- two databases, each owned by its migrator role and used at runtime by a restricted
-- role. A role can connect only to its own database: the Core never reaches the
-- accounts, the identity service never reaches the business data. The schemas are
-- applied afterwards by core-migrate and identity-migrate.
\set ON_ERROR_STOP on
\getenv core_migrator SCALENGI_DB_PASSWORD
\getenv core_app SCALENGI_APP_PASSWORD
\getenv identity_migrator SCALENGI_IDENTITY_DB_PASSWORD
\getenv identity_app SCALENGI_IDENTITY_APP_PASSWORD

-- The Core migrator owns security-definer functions that must read through the
-- row-level security of their own tables: it bypasses RLS, without being superuser.
SELECT format('CREATE ROLE scalengi_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS PASSWORD %L', :'core_migrator')\gexec
SELECT format('CREATE ROLE scalengi_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', :'core_app')\gexec
SELECT format('CREATE ROLE identity_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', :'identity_migrator')\gexec
SELECT format('CREATE ROLE identity_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', :'identity_app')\gexec
ALTER ROLE identity_app SET statement_timeout = '10s';
ALTER ROLE identity_app SET lock_timeout = '5s';

CREATE DATABASE scalengi OWNER scalengi_migrator;
CREATE DATABASE scalengi_identity OWNER identity_migrator;
REVOKE ALL ON DATABASE scalengi, scalengi_identity, postgres, template1 FROM PUBLIC;
GRANT CONNECT ON DATABASE scalengi TO scalengi_app;
GRANT CONNECT ON DATABASE scalengi_identity TO identity_app;

\connect scalengi_identity
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO identity_app;
