-- Times are milliseconds since the Unix epoch, UTC, from the Executor host clock.
-- See docs/DESIGN.md section 5.

CREATE TABLE resources (
  id TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL,
  kind TEXT,
  description TEXT,
  endpoint TEXT, -- informational; dibs never calls it
  default_lease_minutes INTEGER NOT NULL,
  max_lease_minutes INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  metadata TEXT NOT NULL DEFAULT '{}', -- JSON object
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One row per reservation, kept for ever. The id is also the lease token.
CREATE TABLE reservations (
  id TEXT PRIMARY KEY NOT NULL,
  resource_id TEXT NOT NULL REFERENCES resources (id),
  holder TEXT NOT NULL, -- self-declared, not verified
  reason TEXT NOT NULL,
  account_id TEXT, -- NULL until identity accounts exist
  status TEXT NOT NULL CHECK (status IN ('active', 'released', 'expired', 'force_released')),
  starts_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ended_at INTEGER,
  ended_by TEXT,
  end_note TEXT,
  renew_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- At most one active row per resource, enforced by SQLite itself.
CREATE UNIQUE INDEX one_active_reservation ON reservations (resource_id) WHERE status = 'active';
CREATE INDEX reservations_by_resource ON reservations (resource_id, created_at);

-- Append-only log of attempts, including refused reserves. No foreign keys: a refusal may name a
-- resource that does not exist.
CREATE TABLE reservation_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  resource_id TEXT NOT NULL,
  reservation_id TEXT, -- NULL for refusals and register
  action TEXT NOT NULL CHECK (
    action IN ('register', 'reserve', 'reserve_refused', 'renew', 'release', 'expire', 'force_release')
  ),
  actor TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}' -- JSON object
);

CREATE INDEX reservation_events_by_resource ON reservation_events (resource_id, at);
