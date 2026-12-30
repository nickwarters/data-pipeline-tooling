-- The reject tables mirror the silver rows they hold aside: the Case row gains
-- the Manager Check columns, and the new Detail Table gets its own.

ALTER TABLE "case_version" ADD COLUMN "manager_check_required" INTEGER;
ALTER TABLE "case_version" ADD COLUMN "manager_check" TEXT;

CREATE TABLE "manager_check_field" (
"case_type" TEXT,
  "source_item_id" TEXT,
  "source_modified_at" TIMESTAMP,
  "source_version" TEXT,
  "source_observation_id" TEXT,
  "field_key" TEXT,
  "value_text" TEXT,
  "failed_rule" TEXT,
  "logical_run_id" TEXT,
  "load_date" TEXT,
  "pipeline_run_id" TEXT
);
