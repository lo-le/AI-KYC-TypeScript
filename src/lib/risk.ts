import { getManifest } from "./manifest";
import type { ChecklistItem } from "./types";

export type RiskState = {
  score: number | null;
  band: "Low" | "Medium" | "High" | "Unassessed";
  completion_score: number;
  base_product_risk: number;
  base_customer_risk: number;
  base_jurisdiction_risk: number;
  checklist_points: number;
  blockers: string[];
  hard_stops: string[];
  review_items: number;
  pending_items: number;
  unknown_items: number;
};

/**
 * Risk aggregation, driven entirely by the manifest:
 * - every answered criterion contributes its per-criterion scoring points for
 *   the answer code it received (codes 2 and 3 count too — an unanswerable
 *   check is real risk, not zero);
 * - a criterion whose `hard_stop_on_answer` matches forces the High band
 *   regardless of the numeric score.
 */
export function riskState(checklist: ChecklistItem[]): RiskState {
  const manifest = getManifest();
  const rm = manifest.risk_model;
  const answered = checklist.filter((item) => item.answer_code !== null);

  if (!answered.length) {
    return {
      score: null,
      band: "Unassessed",
      completion_score: 0,
      base_product_risk: rm.base_product_risk,
      base_customer_risk: rm.base_customer_risk,
      base_jurisdiction_risk: rm.base_jurisdiction_risk,
      checklist_points: 0,
      blockers: [],
      hard_stops: [],
      review_items: 0,
      pending_items: 0,
      unknown_items: checklist.length,
    };
  }

  const checklistPoints = answered.reduce((sum, item) => sum + (item.risk_points ?? 0), 0);
  const score = Math.min(100, rm.base_product_risk + rm.base_customer_risk + rm.base_jurisdiction_risk + checklistPoints);
  const blockers = answered.filter((item) => item.answer_code === 4).map((item) => item.label);
  const hardStops = answered
    .filter((item) => {
      const criterion = manifest.criteriaById.get(item.criteria_id);
      return criterion?.hard_stop_on_answer != null && criterion.hard_stop_on_answer === item.answer_code;
    })
    .map((item) => item.label);

  let band: RiskState["band"];
  if (hardStops.length || blockers.length || score > rm.medium_max) band = "High";
  else if (score > rm.low_max) band = "Medium";
  else band = "Low";

  return {
    score,
    band,
    completion_score: Math.round((answered.length / checklist.length) * 100),
    base_product_risk: rm.base_product_risk,
    base_customer_risk: rm.base_customer_risk,
    base_jurisdiction_risk: rm.base_jurisdiction_risk,
    checklist_points: checklistPoints,
    blockers,
    hard_stops: hardStops,
    review_items: answered.filter((item) => item.answer_code === 3).length,
    pending_items: answered.filter((item) => item.answer_code === 2).length,
    unknown_items: checklist.length - answered.length,
  };
}
