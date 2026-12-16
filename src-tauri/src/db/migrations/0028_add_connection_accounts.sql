-- Extra login accounts for a connection (e.g. an everyday account and an admin
-- account on the same server). The connection's own username / db_password is
-- the "default" account; rows here are the alternatives. Passwords live in the
-- OS keychain under "{connection_id}:account:{account_id}:db_password".

CREATE TABLE connection_accounts (
    id            TEXT PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connection_profiles(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    username      TEXT NOT NULL,
    position      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_connection_accounts_connection ON connection_accounts(connection_id);

-- Optional label for the default account (falls back to the username).
ALTER TABLE connection_profiles ADD COLUMN default_account_name TEXT;
-- Which account connections use: NULL means the default account.
ALTER TABLE connection_profiles ADD COLUMN active_account_id TEXT;
