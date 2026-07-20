"use client";

/** Fetch helper mirroring the old api() wrapper: throws server detail text. */
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
    ...options,
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const body = await res.json();
      message = Array.isArray(body.detail) ? body.detail.join("; ") : (body.detail ?? message);
    } catch {
      /* non-JSON error body */
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

export function statusLabel(status: string | null | undefined): string {
  return String(status ?? "not_started").replaceAll("_", " ");
}

export function statusClass(status: string): string {
  if (status === "satisfied") return "good";
  if (status === "pending_client" || status === "needs_client_info") return "amber";
  if (status === "pending_human_review" || status === "needs_human_review") return "blue";
  if (status === "escalated" || status === "blocked" || status === "failed_or_blocked") return "red";
  return "neutral";
}

export function riskClass(band: string | undefined): string {
  if (band === "Low") return "good";
  if (band === "Medium") return "amber";
  if (band === "High") return "red";
  return "neutral";
}

export const ACTIVE_AGENT_TASK_STATUSES = new Set(["queued", "claimed", "running", "in_progress"]);
