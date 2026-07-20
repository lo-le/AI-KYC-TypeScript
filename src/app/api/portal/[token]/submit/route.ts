import { after } from "next/server";
import { z } from "zod";
import { handle } from "@/lib/api";
import { runQueuedAgentTasks } from "@/lib/agent/runner";
import { recordClientSubmission } from "@/lib/store";

export const dynamic = "force-dynamic";
// The submission queues an agent task that runs in the background of this
// same invocation — see maxDuration note in the run route.
export const maxDuration = 300;

const submissionSchema = z.object({
  contact_name: z.string().min(1),
  contact_email: z.string().email(),
  contact_role: z.string().min(1),
  company_name: z.string().min(1),
  company_number: z.string().min(1),
  use_case: z.string().min(1),
  monthly_volume: z.string().default(""),
  monthly_value: z.string().default(""),
  average_transaction: z.string().default(""),
  customer_countries: z.string().default(""),
  nominated_account: z.string().default(""),
  regulatory_confirmation: z.string().default(""),
  supporting_notes: z.string().default(""),
  consent: z.boolean(),
});

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return handle(async () => {
    const submission = submissionSchema.parse(await request.json());
    const kase = await recordClientSubmission(token, submission);
    // The intake queued a kyb_review task; start it once the response is sent
    // so the compliance console shows the agent picking the case up live.
    after(() => runQueuedAgentTasks());
    return kase;
  });
}
