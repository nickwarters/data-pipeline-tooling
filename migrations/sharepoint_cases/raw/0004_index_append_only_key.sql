-- Index the key `case_observation` is appended by.
--
-- An append-only load looks every incoming row up here by its key, and without
-- an index that is a read of the whole table per row -- so each poll costs more
-- than the last. Not UNIQUE: the load itself refuses a repeated key, and a
-- change made for speed should not be able to fail on rows already landed.

CREATE INDEX "idx_case_observation_key" ON "case_observation" ("source_observation_id");
