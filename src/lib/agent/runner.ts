import {
  addEvidence,
  claimAgentTask,
  completeAgentTask,
  failAgentTask,
  getCase,
} from "../store";
import { getManifest } from "../manifest";
import type { EvidencePayload, EvidenceRecord } from "../types";
import { SOURCE_GENERATORS } from "./evidence";
import { agentModel, evaluateCriterion } from "./llm";
import { submitChecklistAnswers } from "../store";

/**
 * In-process agent runner. The original external poller (agent_worker.py)
 * became this module: same claim -> gather evidence -> judge -> complete
 * lifecycle, same store-side validation, but triggered as a background job
 * from the API route instead of polling over HTTP.
 */

export async function runQueuedAgentTasks(workerId = "conduct-agent"): Promise<void> {
  // Drain the queue; each claim is atomic so concurrent invocations are safe.
  for (;;) {
    const task = await claimAgentTask(workerId);
    if (!task) return;
    const taskId = task.id as string;
    try {
      await processTask(taskId, task.case_id as string);
    } catch (error) {
      console.error(`Agent task ${taskId} failed`, error);
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      await failAgentTask(taskId, message).catch((reportError) =>
        console.error(`Failed to report failure for task ${taskId}`, reportError)
      );
    }
  }
}

async function processTask(taskId: string, caseId: string): Promise<void> {
  const kase = await getCase(caseId);
  if (!kase) throw new Error(`case not found: ${caseId}`);
  const manifest = getManifest();
  const activeCriteria = manifest.criteria.filter((c) => !c.human_only);
  const checklistById = new Map(kase.checklist.map((item) => [item.criteria_id, item]));

  // Gather one evidence record per needed source type.
  const neededTypes = [...new Set(activeCriteria.flatMap((c) => c.required_evidence_for_satisfied))].sort();
  const payloads: EvidencePayload[] = [];
  for (const sourceType of neededTypes) {
    const generator = SOURCE_GENERATORS[sourceType];
    if (!generator) {
      console.warn(`No evidence generator registered for source_type=${sourceType}; skipping`);
      continue;
    }
    const payload = await generator(kase);
    if (payload) payloads.push(payload);
  }
  const submitted = await addEvidence(taskId, payloads);
  const evidenceByType = new Map<string, EvidenceRecord>(submitted.map((record) => [record.source_type, record]));

  // Judge and persist each criterion individually so a late failure (e.g. a
  // rate-limit wall) keeps everything already decided instead of losing it.
  let satisfied = 0;
  let review = 0;
  let pending = 0;
  let judged = 0;

  for (const criterion of activeCriteria) {
    const existing = checklistById.get(criterion.id);
    if (existing?.human_locked) {
      console.info(`Skipping ${criterion.id}: locked by human review`);
      continue;
    }

    const gathered = criterion.required_evidence_for_satisfied
      .map((t) => evidenceByType.get(t))
      .filter((ev): ev is EvidenceRecord => Boolean(ev));
    const missingTypes = criterion.required_evidence_for_satisfied.filter((t) => !evidenceByType.has(t));

    // Reuse a previous agent answer only if the evidence is identical
    // (records are content-hashed, so changed source data yields new IDs).
    let answerCode: number;
    if (
      existing &&
      existing.answered_by === "agent" &&
      existing.answer_code !== null &&
      sameSet(existing.evidence_ids, gathered.map((ev) => ev.id))
    ) {
      console.info(`Skipping ${criterion.id}: saved agent answer is based on identical evidence`);
      answerCode = existing.answer_code;
    } else {
      const update = await evaluateCriterion(criterion, gathered, missingTypes);
      const [storedAnswer] = await submitChecklistAnswers(taskId, [update], "agent");
      answerCode = storedAnswer.answer_code ?? update.answer_code;
    }

    judged++;
    if (answerCode === 1) satisfied++;
    else if (answerCode === 3) review++;
    else if (answerCode === 2) pending++;
  }

  const summary =
    `Agent validated ${judged} criteria: ${satisfied} satisfied, ${review} need human review, ` +
    `${pending} need client information.`;
  await completeAgentTask(taskId, summary, agentModel());
  console.info(`Completed agent task ${taskId}: ${summary}`);
}

function sameSet(a: string[], b: string[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  return setA.size === setB.size && [...setA].every((item) => setB.has(item));
}
