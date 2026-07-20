import { after } from "next/server";
import { handle } from "@/lib/api";
import { runQueuedAgentTasks } from "@/lib/agent/runner";
import { createAgentTask, getCase, NotFoundError } from "@/lib/store";
import { ValidationError } from "@/lib/util";

export const dynamic = "force-dynamic";
// The full agent run makes ~12 sequential LLM calls plus live registry
// lookups; allow the background portion to run to completion on Vercel.
export const maxDuration = 300;

export async function POST(_request: Request, { params }: { params: Promise<{ caseId: string }> }) {
  const { caseId } = await params;
  return handle(async () => {
    const kase = await getCase(caseId);
    if (!kase) throw new NotFoundError("case not found");
    if (!kase.client_submission) {
      throw new ValidationError(["client portal submission is required before queuing the agent"]);
    }
    const task = await createAgentTask(caseId, "kyb_review", "manual_compliance_ui", {
      case_updated_at: kase.updated_at,
    });
    // Respond immediately; the agent drains the queue after the response is sent.
    after(() => runQueuedAgentTasks());
    return task;
  });
}
