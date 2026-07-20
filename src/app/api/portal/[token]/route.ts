import { handle } from "@/lib/api";
import { getCaseByToken, NotFoundError } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return handle(async () => {
    const kase = await getCaseByToken(token);
    if (!kase) throw new NotFoundError("portal token not found");
    return {
      case_id: kase.id,
      company_name: kase.company_name,
      company_number: kase.company_number,
      service_requested: kase.service_requested,
      use_case: kase.use_case,
      status: kase.status,
      already_submitted: Boolean(kase.client_submission),
    };
  });
}
