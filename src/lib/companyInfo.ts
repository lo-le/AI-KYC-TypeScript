import { companiesHouse, formatChAddress } from "./agent/connectors";
import { utcnow } from "./util";

export type CompanySummary = {
  company_name: string;
  company_number: string;
  company_status: string;
  company_type: string;
  date_of_creation: string;
  sic_codes: string[];
  registered_office_address: Record<string, unknown>;
  source_url: string;
};

export async function companyProfileSummary(companyNumber: string): Promise<CompanySummary> {
  const clean = companyNumber.trim().toUpperCase();
  if (!clean) throw new Error("company number is required");
  const data = await companiesHouse.profile(clean);
  const number = (data.company_number as string) ?? clean;
  return {
    company_name: (data.company_name as string) ?? clean,
    company_number: number,
    company_status: (data.company_status as string) ?? "",
    company_type: (data.type as string) ?? "",
    date_of_creation: (data.date_of_creation as string) ?? "",
    sic_codes: (data.sic_codes as string[]) ?? [],
    registered_office_address: (data.registered_office_address as Record<string, unknown>) ?? {},
    source_url: `https://find-and-update.company-information.service.gov.uk/company/${number}`,
  };
}

function formatControllingParties(items: Record<string, unknown>[]): string {
  if (!items.length) return "No active PSC entries returned";
  const descriptions = items.slice(0, 6).map((item) => {
    const name = (item.name as string) ?? (item.description as string) ?? "Unnamed PSC";
    const controls = ((item.natures_of_control as string[]) ?? []).join(", ");
    return controls ? `${name} (${controls})` : name;
  });
  if (items.length > 6) descriptions.push(`+${items.length - 6} more`);
  return descriptions.join("; ");
}

export async function companyInfoRows(companyNumber: string) {
  const profile = await companyProfileSummary(companyNumber);
  const psc = await companiesHouse.personsWithSignificantControl(profile.company_number);
  return {
    source_name: "Companies House page",
    source_url: profile.source_url,
    fetched_at: utcnow(),
    rows: [
      { label: "Founded", value: profile.date_of_creation.slice(0, 4) || "Not available" },
      { label: "Status", value: profile.company_status || "Not available" },
      { label: "Type", value: profile.company_type || "Not available" },
      { label: "Activity", value: profile.sic_codes.join(", ") || "Not listed" },
      { label: "Control", value: formatControllingParties(psc.items ?? []) },
      { label: "Registered office", value: formatChAddress(profile.registered_office_address) },
    ],
  };
}
