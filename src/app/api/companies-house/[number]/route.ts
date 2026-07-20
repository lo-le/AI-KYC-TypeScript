import { handle } from "@/lib/api";
import { companyProfileSummary } from "@/lib/companyInfo";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ number: string }> }) {
  const { number } = await params;
  return handle(() => companyProfileSummary(number));
}
