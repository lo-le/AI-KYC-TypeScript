import { handle } from "@/lib/api";
import { companyInfoRows } from "@/lib/companyInfo";
import { getCase, NotFoundError } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ caseId: string }> }) {
  const { caseId } = await params;
  return handle(async () => {
    const kase = await getCase(caseId);
    if (!kase) throw new NotFoundError("case not found");
    return companyInfoRows(kase.company_number);
  });
}
