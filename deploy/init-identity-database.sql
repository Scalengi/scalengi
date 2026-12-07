\getenv app_password SCALENGI_IDENTITY_APP_PASSWORD
CREATE ROLE identity_app LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON DATABASE scalengi_identity FROM PUBLIC;
GRANT CONNECT ON DATABASE scalengi_identity TO identity_app;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO identity_app;
ALTER ROLE identity_app SET statement_timeout = '10s';
ALTER ROLE identity_app SET lock_timeout = '5s';
