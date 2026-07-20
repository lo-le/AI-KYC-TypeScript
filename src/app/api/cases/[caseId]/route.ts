import { handle } from "@/lib/api";
import { deleteCase, getCase, NotFoundError } from "@/lib/store";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ caseId: string }> };

export async function GET(_request: Request, { params }: Params) {
  const { caseId } = await params;
  return handle(async () => {
    const kase = await getCase(caseId);
    if (!kase) throw new NotFoundError("case not found");
    return kase;
  });
}

export async function DELETE(_request: Request, { params }: Params) {
  const { caseId } = await params;
  return handle(async () => {
    if (!(await deleteCase(caseId))) throw new NotFoundError("case not found");
    return { deleted: true, case_id: caseId };
  });
}
