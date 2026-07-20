import { z } from "zod";
import { handle } from "@/lib/api";
import { companyProfileSummary } from "@/lib/companyInfo";
import { sendInviteForCase } from "@/lib/invite";
import { createCase, getCase } from "@/lib/store";

export const dynamic = "force-dynamic";

const WISE_DEFAULTS = {
  company_name: "Wise Payments Limited",
  company_number: "07209813",
  service_requested: "Barclays safeguarding cash deposit account",
  use_case: "Safeguarding UK customer funds held as cash deposits with Barclays Bank PLC",
};

const bodySchema = z.object({
  company_name: z.string().default(WISE_DEFAULTS.company_name),
  company_number: z.string().min(1).default(WISE_DEFAULTS.company_number),
  service_requested: z.string().min(1).default(WISE_DEFAULTS.service_requested),
  use_case: z.string().min(1).default(WISE_DEFAULTS.use_case),
  analyst_email: z.string().default("financial-institutions-kyb@barclays.example"),
  send_invite: z.boolean().default(true),
});

export async function POST(request: Request) {
  return handle(async () => {
    const payload = bodySchema.parse(await request.json());
    // Normalize against the live register so the case carries the legal name.
    const profile = await companyProfileSummary(payload.company_number);
    let kase = await createCase({
      company_name: profile.company_name,
      company_number: profile.company_number,
      service_requested: payload.service_requested,
      use_case: payload.use_case,
      analyst_email: payload.analyst_email,
    });
    if (payload.send_invite && !kase.duplicate) {
      await sendInviteForCase(kase, new URL(request.url).origin);
      kase = (await getCase(kase.id)) ?? kase;
    }
    return kase;
  });
}
