import { readFileSync } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { z } from "zod";

export const ANSWER_CODES = [1, 2, 3, 4] as const;
export type AnswerCode = (typeof ANSWER_CODES)[number];

const scoringSchema = z
  .record(z.string(), z.number().int())
  .refine((s) => ANSWER_CODES.every((code) => String(code) in s), {
    message: "scoring must cover answer codes 1-4",
  });

const criterionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  question: z.string().min(1),
  regulation: z.string().min(1),
  required_evidence_for_satisfied: z.array(z.string()).default([]),
  can_agent_mark_satisfied: z.boolean().default(false),
  scoring: scoringSchema,
  hard_stop_on_answer: z.number().int().optional(),
  human_only: z.boolean().default(false),
});

const answerSchema = z.object({
  value: z.string().min(1),
  label: z.string().min(1),
  default_risk_points: z.number().int(),
});

const manifestSchema = z.object({
  version: z.number(),
  name: z.string(),
  scenario: z.record(z.string(), z.unknown()).default({}),
  risk_model: z.object({
    base_product_risk: z.number().int().default(0),
    base_customer_risk: z.number().int().default(0),
    base_jurisdiction_risk: z.number().int().default(0),
    low_max: z.number().int().default(30),
    medium_max: z.number().int().default(64),
  }),
  answers: z.record(z.string(), answerSchema).refine(
    (a) => ANSWER_CODES.every((code) => String(code) in a),
    { message: "manifest must define answers 1-4" }
  ),
  criteria: z.array(criterionSchema).min(1),
});

export type ManifestCriterion = z.infer<typeof criterionSchema>;
export type ComplianceManifest = z.infer<typeof manifestSchema> & {
  criteriaById: Map<string, ManifestCriterion>;
};

let cached: ComplianceManifest | null = null;

export function getManifest(): ComplianceManifest {
  if (cached) return cached;
  const file = path.join(process.cwd(), "compliance_manifest.yaml");
  const parsed = manifestSchema.parse(YAML.parse(readFileSync(file, "utf-8")));
  const criteriaById = new Map(parsed.criteria.map((c) => [c.id, c]));
  if (criteriaById.size !== parsed.criteria.length) {
    throw new Error("Duplicate criterion ids in compliance manifest");
  }
  cached = { ...parsed, criteriaById };
  return cached;
}

export function answerValue(code: AnswerCode): string {
  return getManifest().answers[code].value;
}

export function isAnswerCode(code: number): code is AnswerCode {
  return (ANSWER_CODES as readonly number[]).includes(code);
}
