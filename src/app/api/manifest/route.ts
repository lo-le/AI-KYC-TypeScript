import { handle } from "@/lib/api";
import { getManifest } from "@/lib/manifest";

export async function GET() {
  return handle(async () => {
    const { criteriaById: _criteriaById, ...raw } = getManifest();
    return raw;
  });
}
