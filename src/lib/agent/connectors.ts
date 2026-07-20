import { mkdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

/**
 * Real data connectors. Nothing here is simulated: when a source is
 * unavailable, evidence is omitted, never fabricated.
 */

export class ConfigurationError extends Error {}

// ---------------------------------------------------------------------------
// Companies House
// ---------------------------------------------------------------------------

export type CompanyProfile = Record<string, unknown> & {
  company_name?: string;
  company_number?: string;
  company_status?: string;
  type?: string;
  date_of_creation?: string;
  sic_codes?: string[];
  registered_office_address?: Record<string, unknown>;
};

const CH_BASE = "https://api.company-information.service.gov.uk";

function chHeaders(): HeadersInit {
  const apiKey = process.env.COMPANIES_HOUSE_API_KEY;
  if (!apiKey) {
    throw new ConfigurationError(
      "COMPANIES_HOUSE_API_KEY is not set. Entity/ownership evidence must come from the real Companies House API — get a free key at https://developer.company-information.service.gov.uk/"
    );
  }
  return { Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString("base64")}` };
}

async function chGet(pathname: string): Promise<Record<string, unknown> | null> {
  const resp = await fetch(`${CH_BASE}${pathname}`, { headers: chHeaders(), signal: AbortSignal.timeout(30_000) });
  if (resp.status === 404) return null;
  if (resp.status === 401) throw new Error("Companies House rejected the API key (401). Check COMPANIES_HOUSE_API_KEY.");
  if (!resp.ok) throw new Error(`Companies House request failed: HTTP ${resp.status} for ${pathname}`);
  return (await resp.json()) as Record<string, unknown>;
}

export const companiesHouse = {
  async profile(companyNumber: string): Promise<CompanyProfile> {
    const data = await chGet(`/company/${encodeURIComponent(companyNumber)}`);
    if (!data) throw new Error(`Companies House has no record for company number ${companyNumber}`);
    return data as CompanyProfile;
  },
  async filingHistory(companyNumber: string): Promise<{ items: Record<string, unknown>[] }> {
    const data = await chGet(`/company/${encodeURIComponent(companyNumber)}/filing-history`);
    return (data as { items: Record<string, unknown>[] }) ?? { items: [] };
  },
  async personsWithSignificantControl(companyNumber: string): Promise<{ items: Record<string, unknown>[] }> {
    const data = await chGet(`/company/${encodeURIComponent(companyNumber)}/persons-with-significant-control`);
    return (data as { items: Record<string, unknown>[] }) ?? { items: [] };
  },
  async officers(companyNumber: string): Promise<{ items: Record<string, unknown>[] }> {
    const data = await chGet(`/company/${encodeURIComponent(companyNumber)}/officers`);
    return (data as { items: Record<string, unknown>[] }) ?? { items: [] };
  },
};

// ---------------------------------------------------------------------------
// UK Sanctions List (FCDO) — the single UK designation source since the OFSI
// consolidated list retired on 28 Jan 2026.
// ---------------------------------------------------------------------------

const SANCTIONS_CSV_URL = "https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.csv";
const SANCTIONS_CACHE_MAX_AGE_MS = 24 * 3600 * 1000;
const NAME_COLUMNS = ["Name 1", "Name 2", "Name 3", "Name 4", "Name 5", "Name 6"];

function sanctionsCachePath(): string {
  // Vercel's filesystem is read-only except /tmp; locally use ./data.
  const dir = process.env.VERCEL ? "/tmp" : path.join(process.cwd(), "data");
  return path.join(dir, "uk_sanctions_list.csv");
}

function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

/** Minimal CSV parser that handles quoted fields and embedded commas/newlines. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

let sanctionsCache: { names: Set<string>; reportDate: string } | null = null;

async function loadSanctionsNames(): Promise<{ names: Set<string>; reportDate: string }> {
  if (sanctionsCache) return sanctionsCache;

  const cachePath = sanctionsCachePath();
  let fresh = false;
  if (existsSync(cachePath)) {
    fresh = Date.now() - statSync(cachePath).mtimeMs < SANCTIONS_CACHE_MAX_AGE_MS;
  }
  if (!fresh) {
    const resp = await fetch(SANCTIONS_CSV_URL, { signal: AbortSignal.timeout(300_000) });
    if (!resp.ok) throw new Error(`UK Sanctions List download failed: HTTP ${resp.status}`);
    mkdirSync(path.dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, Buffer.from(await resp.arrayBuffer()));
  }

  let text = readFileSync(cachePath, "utf-8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let reportDate = "unknown";
  if (text.startsWith("Report Date:")) {
    const newline = text.indexOf("\n");
    reportDate = text.slice("Report Date:".length, newline).trim();
    text = text.slice(newline + 1);
  }

  const rows = parseCsv(text);
  const header = rows[0] ?? [];
  const nameIndexes = NAME_COLUMNS.map((col) => header.indexOf(col)).filter((i) => i >= 0);
  const names = new Set<string>();
  for (const row of rows.slice(1)) {
    const full = normalizeName(nameIndexes.map((i) => row[i] ?? "").filter(Boolean).join(" "));
    if (full) names.add(full);
  }
  sanctionsCache = { names, reportDate };
  return sanctionsCache;
}

export type SanctionsResult = {
  list_source: string;
  report_date: string;
  names_screened: string[];
  matches: { name: string; match_type: "exact" | "partial"; list_entry?: string }[];
};

export async function screenSanctions(namesToCheck: string[]): Promise<SanctionsResult> {
  const { names: designated, reportDate } = await loadSanctionsNames();
  const matches: SanctionsResult["matches"] = [];

  for (const raw of namesToCheck) {
    const candidate = normalizeName(raw);
    if (!candidate) continue;
    if (designated.has(candidate)) {
      matches.push({ name: raw, match_type: "exact" });
      continue;
    }
    // Token-subset match catches reordered/expanded variants ("PUTIN, Vladimir"
    // vs "vladimir vladimirovich putin"). Require >=2 tokens on the smaller
    // side so single-token aliases don't match everyone sharing one name part.
    const candidateTokens = new Set(candidate.split(" "));
    for (const entry of designated) {
      if (entry === candidate) continue;
      const entryTokens = new Set(entry.split(" "));
      const [smaller, larger] =
        candidateTokens.size <= entryTokens.size ? [candidateTokens, entryTokens] : [entryTokens, candidateTokens];
      if (smaller.size >= 2 && [...smaller].every((t) => larger.has(t))) {
        matches.push({ name: raw, match_type: "partial", list_entry: entry });
        break;
      }
    }
  }

  return { list_source: SANCTIONS_CSV_URL, report_date: reportDate, names_screened: namesToCheck, matches };
}

// ---------------------------------------------------------------------------
// FCA Financial Services Register (optional)
// ---------------------------------------------------------------------------

const FCA_BASE = "https://register.fca.org.uk/services/V0.1";

function fcaHeaders(): HeadersInit | null {
  const email = process.env.FCA_API_EMAIL;
  const apiKey = process.env.FCA_API_KEY;
  if (!email || !apiKey) return null;
  return { "X-Auth-Email": email, "X-Auth-Key": apiKey };
}

export function fcaConfigured(): boolean {
  return fcaHeaders() !== null;
}

export async function fcaSearchFirm(name: string): Promise<Record<string, unknown>[]> {
  const headers = fcaHeaders();
  if (!headers) return [];
  const resp = await fetch(`${FCA_BASE}/Search?q=${encodeURIComponent(name)}&type=firm`, {
    headers,
    signal: AbortSignal.timeout(30_000),
  });
  if (!resp.ok) throw new Error(`FCA register search failed: HTTP ${resp.status}`);
  const body = (await resp.json()) as { Data?: Record<string, unknown>[] };
  return body.Data ?? [];
}

export async function fcaFirm(frn: string): Promise<Record<string, unknown> | null> {
  const headers = fcaHeaders();
  if (!headers) return null;
  const resp = await fetch(`${FCA_BASE}/Firm/${encodeURIComponent(frn)}`, {
    headers,
    signal: AbortSignal.timeout(30_000),
  });
  if (!resp.ok) throw new Error(`FCA register firm lookup failed: HTTP ${resp.status}`);
  const body = (await resp.json()) as { Data?: Record<string, unknown>[] };
  return body.Data?.[0] ?? null;
}

// ---------------------------------------------------------------------------
// GDELT adverse media (keyless)
// ---------------------------------------------------------------------------

export type GdeltArticle = { domain?: string; title?: string; url?: string; seendate?: string };

export async function gdeltAdverseMedia(companyName: string): Promise<{ query: string; articles: GdeltArticle[] } | null> {
  const query = `"${companyName}" (fine OR fraud OR laundering OR sanctions OR investigation OR penalty OR breach)`;
  try {
    const params = new URLSearchParams({
      query,
      mode: "artlist",
      format: "json",
      maxrecords: "15",
      timespan: "24m",
    });
    const resp = await fetch(`https://api.gdeltproject.org/api/v2/doc/doc?${params}`, {
      headers: { "User-Agent": "conduct-kyb-agent/2.0" },
      signal: AbortSignal.timeout(60_000),
    });
    if (!resp.ok) {
      console.warn(`GDELT adverse media search unavailable (HTTP ${resp.status}); omitting adverse_media evidence`);
      return null;
    }
    const body = (await resp.json()) as { articles?: GdeltArticle[] };
    return { query, articles: body.articles ?? [] };
  } catch (error) {
    console.warn(`GDELT adverse media search failed (${String(error)}); omitting adverse_media evidence`);
    return null;
  }
}

export function formatChAddress(address: Record<string, unknown> | undefined | null): string {
  const parts = ["premises", "address_line_1", "address_line_2", "locality", "region", "postal_code", "country"]
    .map((key) => (address?.[key] as string) ?? "")
    .filter(Boolean);
  return parts.join(", ") || "not available";
}
