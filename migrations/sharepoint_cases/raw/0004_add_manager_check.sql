-- Land the Manager Check the review application records on a Case row: the
-- Yes/No marker and the JSON blob of the form's answers. A list not yet
-- provisioned with them lands both null.

ALTER TABLE "case_observation" ADD COLUMN "ManagerCheckRequired" INTEGER;
ALTER TABLE "case_observation" ADD COLUMN "ManagerCheck" TEXT;
