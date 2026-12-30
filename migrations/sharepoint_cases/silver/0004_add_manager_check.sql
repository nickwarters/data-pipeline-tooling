-- The silver twin of raw's Manager Check columns, and the Detail Table the
-- `manager_check` blob explodes into: `manager_check_field`, one row per observation and field.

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
  "pipeline_run_id" TEXT
);
