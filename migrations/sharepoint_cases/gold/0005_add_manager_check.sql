-- `case_current` carries the Manager Check marker. The blob itself is not
-- republished: it is the `manager_check_field` Detail Table, reduced to each Case's
-- winning observation like the other Detail Tables.

ALTER TABLE "case_current" ADD COLUMN "manager_check_required" INTEGER;

CREATE TABLE "manager_check_field" (
"case_type" TEXT,
  "source_item_id" TEXT,
  "source_modified_at" TEXT,
  "source_version" TEXT,
  "source_observation_id" TEXT,
  "field_key" TEXT,
  "value_text" TEXT,
  "pipeline_run_id" TEXT,
  "case_id" TEXT,
  "as_of_utc" TEXT
);
