import { handle } from "@/lib/api";
import { verifyAuditChain } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET() {
  return handle(() => verifyAuditChain());
}
