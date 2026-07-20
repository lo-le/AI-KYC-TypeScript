import OpenAI from "openai";
import type { ManifestCriterion } from "../manifest";
import type { AnswerUpdate, EvidenceRecord } from "../types";
import { ConfigurationError } from "./connectors";
import { VENDOR_ONLY_EVIDENCE } from "./evidence";

let client: OpenAI | null = null;

function getClient(): OpenAI {
  if (client) return client;
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new ConfigurationError(
      "OPENAI_API_KEY is not set. The agent requires a live model to reason over evidence — there is no template fallback."
    );
  }
  client = new OpenAI({ apiKey });
  return client;
}

export function agentModel(): string {
  return process.env.OPENAI_MODEL ?? "gpt-4.1-mini";
}

/**
 * Governance clamp, enforced outside the model. The LLM proposes an answer;
 * hard manifest rules can only make it stricter:
 * - missing evidence the client could supply  -> needs_client_info (2)
 * - missing vendor-only evidence (e.g. PEP)   -> needs_human_review (3);
 *   the original routed this to the client, who cannot run PEP screening
 * - satisfied on a non-self-certifiable criterion -> needs_human_review (3)
 */
export function clampAnswerCode(
  criterion: Pick<ManifestCriterion, "id" | "can_agent_mark_satisfied">,
  llmCode: number,
  missingTypes: string[]
): { code: number; note: string | null } {
  if (missingTypes.length) {
    const clientSuppliable = missingTypes.filter((t) => !VENDOR_ONLY_EVIDENCE.has(t));
    if (clientSuppliable.length) {
      const note =
        llmCode === 2
          ? null
          : `Overridden to needs_client_info: required evidence not yet available (${missingTypes.join(", ")}).`;
      return { code: 2, note };
    }
    const note =
      llmCode === 3
        ? null
        : `Overridden to needs_human_review: required evidence (${missingTypes.join(", ")}) comes from a vendor screening source that is not connected, so a human analyst must complete this check.`;
    return { code: 3, note };
  }
  if (llmCode === 1 && !criterion.can_agent_mark_satisfied) {
    return {
      code: 3,
      note: "Overridden to needs_human_review: this criterion cannot be self-certified by an agent under governance policy.",
    };
  }
  if (![1, 2, 3, 4].includes(llmCode)) {
    throw new Error(`Model returned invalid answer_code ${llmCode} for ${criterion.id}`);
  }
  return { code: llmCode, note: null };
}

async function withRateLimitRetry<T>(call: () => Promise<T>, maxAttempts = 6): Promise<T> {
  let delay = 5_000;
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status !== 429 || attempt === maxAttempts) throw error;
      console.warn(`Rate limited by OpenAI (attempt ${attempt}/${maxAttempts}), waiting ${Math.round(delay / 1000)}s`);
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 1.6, 60_000);
    }
  }
}

/**
 * Ask the model to judge one criterion from the gathered evidence. Throws on
 * failure — intentionally no template fallback, so a broken model surfaces as
 * a failed agent run instead of silently producing canned text.
 */
export async function evaluateCriterion(
  criterion: ManifestCriterion,
  evidence: EvidenceRecord[],
  missingTypes: string[]
): Promise<AnswerUpdate> {
  const prompt = {
    criterion: {
      id: criterion.id,
      label: criterion.label,
      question: criterion.question,
      regulation: criterion.regulation,
      can_agent_mark_satisfied: criterion.can_agent_mark_satisfied,
    },
    answer_codes: {
      "1": "satisfied - evidence fully supports this criterion",
      "2": "needs_client_info - cannot be assessed until the client supplies more information",
      "3": "needs_human_review - evidence gathered but a human compliance analyst must judge or approve it",
      "4": "failed_or_blocked - evidence shows a genuine problem (e.g. a sanctions hit, a red flag)",
    },
    missing_evidence_types: missingTypes,
    evidence: evidence.map((ev) => ({
      id: ev.id,
      source_type: ev.source_type,
      title: ev.title,
      summary: ev.summary,
    })),
  };

  const openai = getClient();
  const model = agentModel();
  const baseParams = {
    model,
    input: [
      {
        role: "system" as const,
        content:
          "You are a KYB/KYC compliance analyst agent. Read the evidence for one manifest criterion and decide the " +
          "correct answer_code (1-4, see answer_codes). Only rely on facts present in the supplied evidence summaries " +
          "- never invent verification, documents, or checks that aren't there. If evidence is thin or the criterion " +
          "cannot legitimately be self-certified, say so; do not default to 'satisfied' to be agreeable. " +
          'Reply with strict JSON: {"answer_code": <int 1-4>, "justification": "...", "next_action": "...", ' +
          '"confidence": <int 0-100>}. justification and next_action should be one or two sentences each, grounded ' +
          "only in the evidence given.",
      },
      { role: "user" as const, content: JSON.stringify(prompt) },
    ],
    text: { format: { type: "json_object" as const } },
    max_output_tokens: 600,
  };

  const response = await withRateLimitRetry(async () => {
    try {
      // Reasoning models burn output tokens on hidden reasoning unless capped
      // low; non-reasoning models reject the 'reasoning' param outright.
      return await openai.responses.create({ ...baseParams, reasoning: { effort: "low" } });
    } catch (error) {
      if (!(error instanceof OpenAI.BadRequestError) || !String(error.message).toLowerCase().includes("reasoning")) {
        throw error;
      }
      return openai.responses.create(baseParams);
    }
  });

  const data = JSON.parse(response.output_text) as {
    answer_code: number;
    justification?: string;
    next_action?: string;
    confidence?: number;
  };

  let justification = String(data.justification ?? "").trim();
  let nextAction = String(data.next_action ?? "").trim() || "No client action needed.";
  const confidence = Math.max(0, Math.min(100, Math.trunc(Number(data.confidence ?? 50))));
  if (justification.length < 12) {
    throw new Error(`Model returned an insufficient justification for ${criterion.id}: ${JSON.stringify(justification)}`);
  }

  const { code, note } = clampAnswerCode(criterion, Number(data.answer_code), missingTypes);
  if (note) {
    justification = `${justification} [${note}]`;
    if (code === 3) {
      nextAction = "Route to a human compliance analyst for final determination.";
    } else if (code === 2) {
      const clientSuppliable = missingTypes.filter((t) => !VENDOR_ONLY_EVIDENCE.has(t));
      nextAction = `Request or wait for client-submitted information covering: ${clientSuppliable.join(", ")}.`;
    }
  }

  return {
    criteria_id: criterion.id,
    answer_code: code,
    justification,
    evidence_ids: evidence.map((ev) => ev.id),
    confidence,
    next_action: nextAction,
  };
}
