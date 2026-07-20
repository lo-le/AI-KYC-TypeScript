import { handle } from "@/lib/api";
import { sendInviteForCase } from "@/lib/invite";
import { getCase, NotFoundError } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ caseId: string }> }) {
  const { caseId } = await params;
  return handle(async () => {
    const kase = await getCase(caseId);
    if (!kase) throw new NotFoundError("case not found");
    return sendInviteForCase(kase, new URL(request.url).origin);
  });
}
