import { createHash, randomBytes } from "node:crypto";
import { withDb, type Q, type Row } from "./db";
import { getManifest, isAnswerCode } from "./manifest";
import { riskState } from "./risk";
import { canonicalJson, newId, stableHash, utcnow, ValidationError } from "./util";
import type {
  AnswerUpdate,
  AppState,
  AuditEvent,
  CaseState,
  ChecklistItem,
  EvidencePayload,
  EvidenceRecord,
  InboxMessage,
} from "./types";

/**
 * Port of the original kyb/store.py with the review fixes applied:
 * - audit events have no FK to cases, so the hash chain survives deletion;
 * - answered_by is a server-side argument, never client input;
 * - risk points come from the manifest scoring for every answer code;
 * - task claiming is an atomic UPDATE (no in-process lock).
 */

const AGENT_WRITER = "agent";

export async function createCase(input: {
  company_name: string;
  company_number: string;
  service_requested: string;
  use_case: string;
  analyst_email: string;
}): Promise<CaseState> {
  return withDb(async (q) => {
    const existing = await q(
      `SELECT id FROM cases
       WHERE company_number = $1 AND service_requested = $2
         AND status NOT IN ('closed', 'declined')
       ORDER BY created_at DESC LIMIT 1`,
      [input.company_number.trim(), input.service_requested.trim()]
    );
    if (existing.rows.length) {
      const state = await caseState(q, existing.rows[0].id as string);
      return { ...state, duplicate: true };
    }

    const caseId = newId("case");
    const token = randomBytes(18).toString("base64url");
    const now = utcnow();
    await q(
      `INSERT INTO cases (id, company_name, company_number, service_requested, use_case,
                          analyst_email, status, portal_token, recommendation, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'draft', $7, '', $8, $8)`,
      [
        caseId,
        input.company_name.trim(),
        input.company_number.trim(),
        input.service_requested.trim(),
        input.use_case.trim(),
        input.analyst_email,
        token,
        now,
      ]
    );
    await appendTimeline(q, caseId, "analyst", "case_created", "Compliance case opened.");
    await appendAudit(q, caseId, "case_created", "Compliance case opened.");
    return caseState(q, caseId);
  });
}

export async function getCase(caseId: string): Promise<CaseState | null> {
  return withDb(async (q) => {
    const row = await q(`SELECT 1 FROM cases WHERE id = $1`, [caseId]);
    return row.rows.length ? caseState(q, caseId) : null;
  });
}

export async function getCaseByToken(token: string): Promise<CaseState | null> {
  return withDb(async (q) => {
    const row = await q(`SELECT id FROM cases WHERE portal_token = $1`, [token]);
    return row.rows.length ? caseState(q, row.rows[0].id as string) : null;
  });
}

export async function deleteCase(caseId: string): Promise<boolean> {
  return withDb(async (q) => {
    const row = await q(`SELECT company_name FROM cases WHERE id = $1`, [caseId]);
    if (!row.rows.length) return false;
    await appendAudit(q, caseId, "case_deleted", `Deleted case for ${row.rows[0].company_name}.`);
    await q(`DELETE FROM cases WHERE id = $1`, [caseId]);
    return true;
  });
}

export async function getState(): Promise<AppState> {
  return withDb(async (q) => {
    const caseRows = await q(`SELECT id FROM cases ORDER BY updated_at DESC`);
    const cases: Record<string, CaseState> = {};
    for (const row of caseRows.rows) {
      const state = await caseState(q, row.id as string);
      cases[state.id] = state;
    }
    const inbox = await q(`SELECT * FROM inbox_messages ORDER BY created_at DESC`);
    const audit = await q(`SELECT * FROM audit_events ORDER BY seq ASC`);
    return {
      cases,
      inbox: inbox.rows as InboxMessage[],
      audit: audit.rows.map(auditRow),
      manifest: publicManifest(),
    };
  });
}

export async function addInboxMessage(input: {
  case_id: string;
  to: string;
  subject: string;
  body: string;
  portal_link?: string | null;
  message_type?: string;
}): Promise<InboxMessage> {
  return withDb(async (q) => {
    await requireCase(q, input.case_id);
    const messageType = input.message_type ?? "client_request";
    const contentHash = stableHash({
      to: input.to,
      subject: input.subject,
      body: input.body,
      portal_link: input.portal_link ?? null,
    });
    const existing = await q(
      `SELECT * FROM inbox_messages WHERE case_id = $1 AND message_type = $2 AND content_hash = $3`,
      [input.case_id, messageType, contentHash]
    );
    if (existing.rows.length) return existing.rows[0] as InboxMessage;

    const id = newId("msg");
    const now = utcnow();
    await q(
      `INSERT INTO inbox_messages (id, case_id, recipient_email, subject, body, portal_link,
                                   message_type, status, content_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'sent_simulated', $8, $9)`,
      [id, input.case_id, input.to, input.subject, input.body, input.portal_link ?? null, messageType, contentHash, now]
    );
    await q(`UPDATE cases SET status = 'awaiting_client', updated_at = $1 WHERE id = $2`, [now, input.case_id]);
    await appendTimeline(q, input.case_id, "system", "email_sent", `Simulated client email sent to ${input.to}: ${input.subject}`);
    await appendAudit(q, input.case_id, "email_sent", input.subject);
    const inserted = await q(`SELECT * FROM inbox_messages WHERE id = $1`, [id]);
    return inserted.rows[0] as InboxMessage;
  });
}

export async function recordClientSubmission(token: string, submission: Record<string, unknown>): Promise<CaseState> {
  return withDb(async (q) => {
    const caseRow = await q(`SELECT id FROM cases WHERE portal_token = $1`, [token]);
    if (!caseRow.rows.length) throw new NotFoundError("portal token not found");
    const caseId = caseRow.rows[0].id as string;
    const now = utcnow();
    const payload = { ...submission, submitted_at: now, source: "client_portal" };
    const contentHash = stableHash(payload);
    await q(
      `INSERT INTO client_submissions (id, case_id, contact_name, contact_email, contact_role,
                                       payload_json, content_hash, submitted_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (case_id, content_hash) DO NOTHING`,
      [
        newId("sub"),
        caseId,
        (submission.contact_name as string) ?? null,
        (submission.contact_email as string) ?? null,
        (submission.contact_role as string) ?? null,
        JSON.stringify(payload),
        contentHash,
        now,
      ]
    );
    await q(`UPDATE cases SET status = 'agent_task_queued', updated_at = $1 WHERE id = $2`, [now, caseId]);
    await appendTimeline(q, caseId, "client", "client_submission", "Client submitted intake data through the portal.");
    await appendAudit(q, caseId, "client_submission", "Client submitted intake data.");
    await createAgentTaskTx(q, caseId, "kyb_review", "client_submission", { submission_hash: contentHash });
    return caseState(q, caseId);
  });
}

export async function createAgentTask(
  caseId: string,
  taskType: string,
  trigger: string,
  inputPayload: unknown
): Promise<Row> {
  return withDb(async (q) => {
    await requireCase(q, caseId);
    return createAgentTaskTx(q, caseId, taskType, trigger, inputPayload);
  });
}

async function createAgentTaskTx(q: Q, caseId: string, taskType: string, trigger: string, inputPayload: unknown): Promise<Row> {
  const inputHash = stableHash(inputPayload);
  const existing = await q(
    `SELECT * FROM agent_tasks WHERE case_id = $1 AND task_type = $2 AND trigger = $3 AND input_hash = $4`,
    [caseId, taskType, trigger, inputHash]
  );
  if (existing.rows.length) return existing.rows[0];

  const taskId = newId("task");
  const now = utcnow();
  await q(
    `INSERT INTO agent_tasks (id, case_id, task_type, trigger, input_hash, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'queued', $6, $6)`,
    [taskId, caseId, taskType, trigger, inputHash, now]
  );
  await q(`UPDATE cases SET status = 'agent_task_queued', updated_at = $1 WHERE id = $2`, [now, caseId]);
  await appendTimeline(q, caseId, "system", "agent_task_queued", `Queued agent task ${taskType} from ${trigger}.`);
  await appendAudit(q, caseId, "agent_task_queued", `${taskType}:${trigger}`);
  const inserted = await q(`SELECT * FROM agent_tasks WHERE id = $1`, [taskId]);
  return inserted.rows[0];
}

/** Atomically claim the oldest queued task; safe under concurrent invocations. */
export async function claimAgentTask(workerId: string): Promise<Row | null> {
  return withDb(async (q) => {
    const now = utcnow();
    const claimed = await q(
      `UPDATE agent_tasks
       SET status = 'claimed', claimed_by = $1, claimed_at = $2, heartbeat_at = $2, updated_at = $2
       WHERE id = (
         SELECT id FROM agent_tasks WHERE status = 'queued'
         ORDER BY created_at ASC LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       RETURNING *`,
      [workerId, now]
    );
    if (!claimed.rows.length) return null;
    const task = claimed.rows[0];
    await q(`UPDATE cases SET status = 'agent_running', updated_at = $1 WHERE id = $2`, [now, task.case_id]);
    await appendTimeline(q, task.case_id as string, "agent", "agent_task_claimed", `Task ${task.id} claimed by ${workerId}.`);
    await appendAudit(q, task.case_id as string, "agent_task_claimed", task.id as string);
    return task;
  });
}

export async function addEvidence(taskId: string, records: EvidencePayload[]): Promise<EvidenceRecord[]> {
  return withDb(async (q) => {
    const task = await requireTask(q, taskId);
    const caseId = task.case_id as string;
    const created: EvidenceRecord[] = [];
    for (const record of records) {
      const errors = ["source_type", "source_name", "title", "summary"].filter(
        (field) => !String(record[field as keyof EvidencePayload] ?? "").trim()
      );
      if (errors.length) throw new ValidationError(errors.map((f) => `evidence.${f} is required`));

      const contentHash = stableHash({
        source_type: record.source_type,
        source_url: record.source_url ?? "",
        summary: record.summary,
        raw_payload: record.raw_payload ?? {},
      });
      const existing = await q(
        `SELECT * FROM evidence_records
         WHERE case_id = $1 AND source_type = $2 AND COALESCE(source_url, '') = COALESCE($3, '') AND content_hash = $4`,
        [caseId, record.source_type, record.source_url ?? "", contentHash]
      );
      if (existing.rows.length) {
        created.push(evidenceRow(existing.rows[0]));
        continue;
      }
      const id = newId("ev");
      await q(
        `INSERT INTO evidence_records (id, case_id, source_type, source_name, source_url, title,
                                       summary, raw_payload_json, content_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          id,
          caseId,
          record.source_type,
          record.source_name,
          record.source_url ?? "",
          record.title,
          record.summary,
          JSON.stringify(record.raw_payload ?? {}),
          contentHash,
          utcnow(),
        ]
      );
      const inserted = await q(`SELECT * FROM evidence_records WHERE id = $1`, [id]);
      created.push(evidenceRow(inserted.rows[0]));
    }
    await appendTimeline(q, caseId, "agent", "evidence_submitted", `Agent submitted ${records.length} evidence record(s).`);
    await appendAudit(q, caseId, "evidence_submitted", `task=${taskId};count=${records.length}`);
    return created;
  });
}

/**
 * `answeredBy` is decided by the calling server code (agent runner or a future
 * analyst UI route), never taken from a request body — that was the governance
 * hole in the original API.
 */
export async function submitChecklistAnswers(
  taskId: string,
  updates: AnswerUpdate[],
  answeredBy: "agent" | "human" = AGENT_WRITER
): Promise<ChecklistItem[]> {
  return withDb(async (q) => {
    const task = await requireTask(q, taskId);
    const caseId = task.case_id as string;
    const stored: string[] = [];

    for (const update of updates) {
      const normalized = await validateAnswer(q, caseId, update, answeredBy);
      const existing = await q(`SELECT * FROM checklist_answers WHERE case_id = $1 AND criteria_id = $2`, [
        caseId,
        normalized.criteria_id,
      ]);
      const existingRow = existing.rows[0];
      if (existingRow && existingRow.human_locked && answeredBy === "agent") {
        throw new ValidationError([
          `${normalized.criteria_id} is locked by human review and cannot be overwritten by agent`,
        ]);
      }
      const answerId = (existingRow?.id as string) ?? newId("ans");
      const now = utcnow();
      await q(
        `INSERT INTO checklist_answers (id, case_id, criteria_id, answer_code, answer_value, risk_points,
                                        confidence, justification, next_action, answered_by, human_locked,
                                        validated_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)
         ON CONFLICT (case_id, criteria_id) DO UPDATE SET
           answer_code = EXCLUDED.answer_code,
           answer_value = EXCLUDED.answer_value,
           risk_points = EXCLUDED.risk_points,
           confidence = EXCLUDED.confidence,
           justification = EXCLUDED.justification,
           next_action = EXCLUDED.next_action,
           answered_by = EXCLUDED.answered_by,
           human_locked = EXCLUDED.human_locked,
           validated_at = EXCLUDED.validated_at,
           updated_at = EXCLUDED.updated_at`,
        [
          answerId,
          caseId,
          normalized.criteria_id,
          normalized.answer_code,
          normalized.answer_value,
          normalized.risk_points,
          normalized.confidence,
          normalized.justification,
          normalized.next_action,
          answeredBy,
          answeredBy === "human",
          now,
        ]
      );
      await q(`DELETE FROM checklist_evidence_links WHERE checklist_answer_id = $1`, [answerId]);
      for (const evidenceId of normalized.evidence_ids) {
        await q(
          `INSERT INTO checklist_evidence_links (checklist_answer_id, evidence_id)
           VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [answerId, evidenceId]
        );
      }
      stored.push(normalized.criteria_id);
    }

    await refreshCaseStatus(q, caseId);
    await appendTimeline(q, caseId, answeredBy, "checklist_answers_validated", `Validated ${stored.length} checklist answer(s).`);
    await appendAudit(q, caseId, "checklist_answers_validated", `task=${taskId};count=${stored.length}`);
    const checklist = await checklistState(q, caseId);
    return checklist.filter((item) => stored.includes(item.criteria_id));
  });
}

export async function completeAgentTask(taskId: string, summary: string, model: string | null, memo?: string | null): Promise<CaseState> {
  return withDb(async (q) => {
    const task = await requireTask(q, taskId);
    const caseId = task.case_id as string;
    const now = utcnow();
    await q(`UPDATE agent_tasks SET status = 'completed', updated_at = $1 WHERE id = $2`, [now, taskId]);
    await q(
      `INSERT INTO agent_runs (id, case_id, task_id, status, summary, memo, model, started_at, completed_at)
       VALUES ($1, $2, $3, 'completed', $4, $5, $6, $7, $8)`,
      [newId("run"), caseId, taskId, summary, memo ?? null, model, (task.claimed_at as string) ?? task.created_at, now]
    );
    await refreshCaseStatus(q, caseId);
    if (summary.trim()) {
      await q(`UPDATE cases SET recommendation = $1, updated_at = $2 WHERE id = $3`, [summary.trim(), now, caseId]);
    }
    await appendTimeline(q, caseId, "agent", "agent_task_completed", summary);
    await appendAudit(q, caseId, "agent_task_completed", taskId);
    return caseState(q, caseId);
  });
}

export async function failAgentTask(taskId: string, error: string): Promise<void> {
  await withDb(async (q) => {
    const task = await requireTask(q, taskId);
    const now = utcnow();
    await q(`UPDATE agent_tasks SET status = 'failed', error = $1, updated_at = $2 WHERE id = $3`, [error, now, taskId]);
    await q(`UPDATE cases SET status = 'agent_failed', updated_at = $1 WHERE id = $2`, [now, task.case_id]);
    await appendTimeline(q, task.case_id as string, "agent", "agent_task_failed", error);
    await appendAudit(q, task.case_id as string, "agent_task_failed", error);
  });
}

export async function verifyAuditChain(): Promise<{ ok: boolean; entries?: number; index?: number; reason?: string }> {
  return withDb(async (q) => {
    const rows = await q(`SELECT * FROM audit_events ORDER BY seq ASC`);
    let previous = "GENESIS";
    for (let index = 0; index < rows.rows.length; index++) {
      const entry = auditRow(rows.rows[index]);
      if (entry.previous_hash !== previous) {
        return { ok: false, index, reason: "previous_hash mismatch" };
      }
      const { entry_hash, ...clone } = entry;
      const expected = createHash("sha256").update(canonicalJson(clone), "utf-8").digest("hex");
      if (entry_hash !== expected) {
        return { ok: false, index, reason: "entry_hash mismatch" };
      }
      previous = entry_hash;
    }
    return { ok: true, entries: rows.rows.length };
  });
}

export class NotFoundError extends Error {}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

async function requireCase(q: Q, caseId: string): Promise<void> {
  const row = await q(`SELECT 1 FROM cases WHERE id = $1`, [caseId]);
  if (!row.rows.length) throw new NotFoundError("case not found");
}

async function requireTask(q: Q, taskId: string): Promise<Row> {
  const row = await q(`SELECT * FROM agent_tasks WHERE id = $1`, [taskId]);
  if (!row.rows.length) throw new NotFoundError("task not found");
  return row.rows[0];
}

async function caseState(q: Q, caseId: string): Promise<CaseState> {
  const caseRow = await q(`SELECT * FROM cases WHERE id = $1`, [caseId]);
  if (!caseRow.rows.length) throw new NotFoundError("case not found");
  const base = caseRow.rows[0];

  const submission = await q(
    `SELECT payload_json FROM client_submissions WHERE case_id = $1 ORDER BY submitted_at DESC LIMIT 1`,
    [caseId]
  );
  const checklist = await checklistState(q, caseId);
  const evidence = await q(`SELECT * FROM evidence_records WHERE case_id = $1 ORDER BY created_at ASC`, [caseId]);
  const timeline = await q(`SELECT * FROM timeline_events WHERE case_id = $1 ORDER BY seq ASC`, [caseId]);
  const runs = await q(`SELECT * FROM agent_runs WHERE case_id = $1 ORDER BY started_at DESC`, [caseId]);
  const tasks = await q(`SELECT * FROM agent_tasks WHERE case_id = $1 ORDER BY created_at DESC`, [caseId]);

  return {
    ...(base as unknown as CaseState),
    client_submission: submission.rows.length ? JSON.parse(submission.rows[0].payload_json as string) : null,
    checklist,
    evidence: evidence.rows.map(evidenceRow),
    timeline: timeline.rows.map(({ seq: _seq, ...rest }) => rest) as CaseState["timeline"],
    agent_runs: runs.rows as CaseState["agent_runs"],
    agent_tasks: tasks.rows as CaseState["agent_tasks"],
    risk: riskState(checklist),
    missing_items: checklist
      .filter((item) => item.answer_code !== 1)
      .map((item) => ({ id: item.id, label: item.label, status: item.status, next_action: item.next_action })),
  };
}

async function checklistState(q: Q, caseId: string): Promise<ChecklistItem[]> {
  const rows = await q(`SELECT * FROM checklist_answers WHERE case_id = $1`, [caseId]);
  const byCriteria = new Map(rows.rows.map((row) => [row.criteria_id as string, row]));
  const manifest = getManifest();
  const checklist: ChecklistItem[] = [];

  for (const criterion of manifest.criteria) {
    const row = byCriteria.get(criterion.id);
    let evidenceIds: string[] = [];
    if (row) {
      const links = await q(`SELECT evidence_id FROM checklist_evidence_links WHERE checklist_answer_id = $1`, [row.id]);
      evidenceIds = links.rows.map((link) => link.evidence_id as string);
    }
    const answerValue = (row?.answer_value as string) ?? "not_started";
    checklist.push({
      id: criterion.id,
      criteria_id: criterion.id,
      label: criterion.label,
      question: criterion.question,
      regulation: criterion.regulation,
      required_evidence_for_satisfied: [...criterion.required_evidence_for_satisfied],
      can_agent_mark_satisfied: criterion.can_agent_mark_satisfied,
      answer_code: (row?.answer_code as number) ?? null,
      answer_value: answerValue,
      status: answerValue,
      risk_points: (row?.risk_points as number) ?? null,
      justification: (row?.justification as string) ?? "",
      evidence_ids: evidenceIds,
      confidence: (row?.confidence as number) ?? 0,
      next_action: (row?.next_action as string) ?? "",
      answered_by: (row?.answered_by as string) ?? null,
      human_locked: Boolean(row?.human_locked),
      human_only: criterion.human_only,
      scoring: criterion.scoring,
    });
  }
  return checklist;
}

function evidenceRow(row: Row): EvidenceRecord {
  return {
    id: row.id as string,
    case_id: row.case_id as string,
    source_type: row.source_type as string,
    source_name: row.source_name as string,
    source_url: (row.source_url as string) ?? "",
    title: row.title as string,
    summary: row.summary as string,
    facts: JSON.parse((row.raw_payload_json as string) || "{}"),
    content_hash: row.content_hash as string,
    created_at: row.created_at as string,
  };
}

function auditRow(row: Row): AuditEvent {
  const { seq: _seq, ...rest } = row;
  return rest as AuditEvent;
}

async function validateAnswer(
  q: Q,
  caseId: string,
  update: AnswerUpdate,
  answeredBy: "agent" | "human"
): Promise<AnswerUpdate & { answer_value: string; risk_points: number }> {
  const manifest = getManifest();
  const errors: string[] = [];

  const criterion = manifest.criteriaById.get(update.criteria_id);
  if (!criterion) {
    throw new ValidationError([`Unknown criteria_id: ${update.criteria_id}`]);
  }

  const answerCode = Number(update.answer_code);
  if (!isAnswerCode(answerCode)) {
    errors.push("answer_code must be one of 1, 2, 3, 4");
  }
  if (answerCode === 1 && answeredBy === "agent" && !criterion.can_agent_mark_satisfied) {
    errors.push(`Agent cannot mark ${criterion.id} as satisfied; submit answer_code 3 for human review`);
  }

  const justification = String(update.justification ?? "").trim();
  if (justification.length < 12) {
    errors.push("justification must be present and specific");
  }
  const nextAction = String(update.next_action ?? "").trim() || "No next action supplied.";

  const confidence = Number.isInteger(update.confidence) ? update.confidence : -1;
  if (confidence < 0 || confidence > 100) {
    errors.push("confidence must be an integer from 0 to 100");
  }

  const evidenceIds = [...new Set(update.evidence_ids ?? [])];
  const evidenceTypes = new Set<string>();
  for (const evidenceId of evidenceIds) {
    const row = await q(`SELECT source_type FROM evidence_records WHERE id = $1 AND case_id = $2`, [evidenceId, caseId]);
    if (!row.rows.length) {
      errors.push(`evidence_id does not exist for this case: ${evidenceId}`);
    } else {
      evidenceTypes.add(row.rows[0].source_type as string);
    }
  }

  if (answerCode === 1) {
    const missing = criterion.required_evidence_for_satisfied.filter((t) => !evidenceTypes.has(t));
    if (missing.length) {
      errors.push(`answer_code 1 requires evidence source types: ${missing.sort().join(", ")}`);
    }
  }

  if (errors.length) throw new ValidationError(errors);

  return {
    ...update,
    criteria_id: criterion.id,
    answer_code: answerCode,
    answer_value: manifest.answers[answerCode].value,
    // Manifest-driven for every code — an unanswerable criterion carries the
    // risk weight the manifest assigns it, not zero.
    risk_points: criterion.scoring[answerCode],
    confidence,
    justification,
    next_action: nextAction,
    evidence_ids: evidenceIds,
  };
}

async function refreshCaseStatus(q: Q, caseId: string): Promise<void> {
  const checklist = await checklistState(q, caseId);
  const risk = riskState(checklist);
  let status: string;
  if (checklist.some((item) => item.answer_code === 4)) status = "blocked";
  else if (checklist.some((item) => item.answer_code === 2)) status = "awaiting_client";
  else if (checklist.some((item) => item.answer_code === 3)) status = "needs_human_review";
  else if (risk.completion_score === 100) status = "ready_for_approval";
  else status = "in_review";
  await q(`UPDATE cases SET status = $1, updated_at = $2 WHERE id = $3`, [status, utcnow(), caseId]);
}

async function appendTimeline(q: Q, caseId: string, actor: string, event: string, detail: string): Promise<void> {
  await q(
    `INSERT INTO timeline_events (id, case_id, actor, event, detail, at) VALUES ($1, $2, $3, $4, $5, $6)`,
    [newId("evt"), caseId, actor, event, detail, utcnow()]
  );
}

async function appendAudit(q: Q, caseId: string | null, event: string, detail: string): Promise<void> {
  const previousRow = await q(`SELECT entry_hash FROM audit_events ORDER BY seq DESC LIMIT 1`);
  const previousHash = previousRow.rows.length ? (previousRow.rows[0].entry_hash as string) : "GENESIS";
  const raw = {
    id: `audit_${randomBytes(5).toString("hex")}`,
    case_id: caseId,
    event,
    detail,
    previous_hash: previousHash,
    at: utcnow(),
  };
  const entryHash = createHash("sha256").update(canonicalJson(raw), "utf-8").digest("hex");
  await q(
    `INSERT INTO audit_events (id, case_id, event, detail, previous_hash, entry_hash, at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [raw.id, caseId, event, detail, previousHash, entryHash, raw.at]
  );
}

function publicManifest(): unknown {
  const manifest = getManifest();
  const { criteriaById: _criteriaById, ...raw } = manifest;
  return raw;
}
