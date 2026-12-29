-- Index the key each append-only table is appended by, for the reason raw's
-- 0004 gives. Each is the key its load declares, observation first.

CREATE INDEX "idx_case_version_key" ON "case_version" ("source_observation_id");
CREATE INDEX "idx_answer_key" ON "answer" ("source_observation_id", "question_id");
CREATE INDEX "idx_answer_capture_key" ON "answer_capture" ("source_observation_id", "question_id", "field_key");
CREATE INDEX "idx_answer_action_key" ON "answer_action" ("source_observation_id", "question_id", "action_id");
CREATE INDEX "idx_general_answer_key" ON "general_answer" ("source_observation_id", "general_key");
CREATE INDEX "idx_conversation_message_key" ON "conversation_message" ("source_observation_id", "seq");
CREATE INDEX "idx_appeal_key" ON "appeal" ("source_observation_id", "appeal_id");
CREATE INDEX "idx_case_detail_key" ON "case_detail" ("source_observation_id", "field_key");
