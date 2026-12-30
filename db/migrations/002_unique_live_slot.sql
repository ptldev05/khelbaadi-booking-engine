-- A slot can have only one live claim. Expiry is evaluated by the server clock;
-- expired claims are removed transactionally before a replacement claim is inserted.
CREATE TABLE slot_claims (
  slot_id TEXT PRIMARY KEY,
  hold_id TEXT NOT NULL UNIQUE REFERENCES holds (id)
);

-- A hold can produce only one booking, even if Confirm is retried.
CREATE UNIQUE INDEX one_booking_per_hold ON bookings (hold_id);

-- Preserve existing live claims when this migration is applied to an existing database.
-- If old data already contains duplicate claims, one row still reserves the slot.
INSERT INTO slot_claims (slot_id, hold_id)
SELECT slot_id, MIN(id)
FROM holds
WHERE status IN ('active', 'confirmed')
GROUP BY slot_id;
