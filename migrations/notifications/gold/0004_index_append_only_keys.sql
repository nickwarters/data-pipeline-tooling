-- Index the key each Notified ledger is appended by.
--
-- An append-only load looks every incoming row up here by its key, and without
-- an index that is a read of the whole ledger per row -- and a ledger only ever
-- grows. Not UNIQUE: legacy `notified_reportable` rows can still hold a null
-- `reportable_at`, and a change made for speed should not be able to fail on
-- rows already landed.

CREATE INDEX "idx_notified_key" ON "notified" ("case_id", "recipient", "message_at");
CREATE INDEX "idx_notified_reportable_key" ON "notified_reportable" ("case_id", "recipient", "reportable_at");
