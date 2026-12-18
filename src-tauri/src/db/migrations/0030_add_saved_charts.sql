-- Charts saved by the user: the query that feeds them and their settings.
CREATE TABLE saved_charts (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    connection_id TEXT NOT NULL REFERENCES connection_profiles(id) ON DELETE CASCADE,
    query_json    TEXT NOT NULL,
    config_json   TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);
CREATE INDEX idx_saved_charts_name ON saved_charts(name);
