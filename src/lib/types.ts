import type { RiskState } from "./risk";

export type ChecklistItem = {
  id: string;
  criteria_id: string;
  label: string;
  question: string;
  regulation: string;
  required_evidence_for_satisfied: string[];
  can_agent_mark_satisfied: boolean;
  answer_code: number | null;
  answer_value: string;
  status: string;
  risk_points: number | null;
  justification: string;
  evidence_ids: string[];
  confidence: number;
  next_action: string;
  answered_by: string | null;
  human_locked: boolean;
  human_only: boolean;
  scoring: Record<string, number>;
};

export type EvidenceRecord = {
  id: string;
  case_id: string;
  source_type: string;
  source_name: string;
  source_url: string;
  title: string;
  summary: string;
  facts: unknown;
  content_hash: string;
  created_at: string;
};

export type TimelineEvent = {
  id: string;
  case_id: string;
  actor: string;
  event: string;
  detail: string;
  at: string;
};

export type AgentTask = {
  id: string;
  case_id: string;
  task_type: string;
  trigger: string;
  status: string;
  claimed_by: string | null;
  claimed_at: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};

export type AgentRun = {
  id: string;
  case_id: string;
  task_id: string | null;
  status: string;
  summary: string;
  memo: string | null;
  model: string | null;
  started_at: string;
  completed_at: string | null;
};

export type InboxMessage = {
  id: string;
  case_id: string;
  recipient_email: string;
  subject: string;
  body: string;
  portal_link: string | null;
  message_type: string;
  status: string;
  created_at: string;
};

export type ClientSubmission = Record<string, unknown> & {
  contact_name?: string;
  contact_email?: string;
  contact_role?: string;
};

export type CaseState = {
  id: string;
  company_name: string;
  company_number: string;
  service_requested: string;
  use_case: string;
  analyst_email: string;
  status: string;
  portal_token: string;
  recommendation: string;
  human_decision: string | null;
  created_at: string;
  updated_at: string;
  client_submission: ClientSubmission | null;
  checklist: ChecklistItem[];
  evidence: EvidenceRecord[];
  timeline: TimelineEvent[];
  agent_runs: AgentRun[];
  agent_tasks: AgentTask[];
  risk: RiskState;
  missing_items: { id: string; label: string; status: string; next_action: string }[];
  duplicate?: boolean;
};

export type AuditEvent = {
  id: string;
  case_id: string | null;
  event: string;
  detail: string;
  previous_hash: string;
  entry_hash: string;
  at: string;
};

export type AppState = {
  cases: Record<string, CaseState>;
  inbox: InboxMessage[];
  audit: AuditEvent[];
  manifest: unknown;
};

export type AnswerUpdate = {
  criteria_id: string;
  answer_code: number;
  justification: string;
  evidence_ids: string[];
  confidence: number;
  next_action: string;
};

export type EvidencePayload = {
  source_type: string;
  source_name: string;
  source_url: string;
  title: string;
  summary: string;
  raw_payload: unknown;
};
