"use client";

import { useEffect, useRef, useState } from "react";
import type { CaseState } from "@/lib/types";
import { api } from "./client";

const WISE = {
  company_number: "07209813",
  company_name: "Wise Payments Limited",
  use_case: "Safeguarding UK customer funds held as cash deposits with Barclays Bank PLC",
};

const SERVICES = [
  "Barclays safeguarding cash deposit account",
  "Business current account",
  "Client money account",
  "Merchant acquiring services",
  "Other",
];

type Lookup = { company_name: string; company_number: string; company_status?: string };

export function NewCaseModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => Promise<void> }) {
  const [companyNumber, setCompanyNumber] = useState(WISE.company_number);
  const [companyName, setCompanyName] = useState(WISE.company_name);
  const [lookupStatus, setLookupStatus] = useState("");
  const [service, setService] = useState(SERVICES[0]);
  const [otherService, setOtherService] = useState("");
  const [useCase, setUseCase] = useState(WISE.use_case);
  const [result, setResult] = useState<{ text: string; kind: "" | "success" | "error" }>({ text: "", kind: "" });
  const lookupTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function lookup(number: string) {
    if (!number.trim()) {
      setCompanyName("");
      setLookupStatus("");
      return;
    }
    setLookupStatus("Looking up Companies House...");
    try {
      const company = await api<Lookup>(`/api/companies-house/${encodeURIComponent(number.trim())}`);
      setCompanyName(company.company_name ?? "");
      setCompanyNumber(company.company_number ?? number);
      setLookupStatus(company.company_status ? `Companies House: ${company.company_status}` : "Companies House match found");
    } catch (error) {
      setCompanyName("");
      setLookupStatus(error instanceof Error ? error.message : String(error));
    }
  }

  function scheduleLookup(number: string) {
    setCompanyNumber(number);
    if (lookupTimer.current) clearTimeout(lookupTimer.current);
    lookupTimer.current = setTimeout(() => lookup(number), 450);
  }

  useEffect(() => {
    lookup(WISE.company_number);
    return () => {
      if (lookupTimer.current) clearTimeout(lookupTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setResult({ text: "Creating case and sending invite...", kind: "" });
    try {
      const kase = await api<CaseState>("/api/cases", {
        method: "POST",
        body: JSON.stringify({
          company_number: companyNumber,
          company_name: companyName,
          service_requested: service === "Other" ? otherService : service,
          use_case: useCase,
          send_invite: true,
        }),
      });
      setResult({
        text: kase.duplicate
          ? `Existing case found for ${kase.company_name}.`
          : `Case created for ${kase.company_name}. Invite sent to the client inbox.`,
        kind: "success",
      });
      await onCreated();
    } catch (error) {
      setResult({ text: error instanceof Error ? error.message : String(error), kind: "error" });
    }
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section className="modal-window panel compact">
        <div className="modal-titlebar">
          <h2>New Case</h2>
          <button className="window-button" onClick={onClose}>
            X
          </button>
        </div>
        <div className="modal-body">
          <div className="panel-head">
            <h2>Client Intake Invite</h2>
          </div>
          <form className="stack" onSubmit={submit}>
            <label>
              Company number
              <input value={companyNumber} onChange={(e) => scheduleLookup(e.target.value)} autoComplete="off" autoFocus />
              <span className="small-note">{lookupStatus}</span>
            </label>
            <label>
              Company
              <input value={companyName} readOnly />
            </label>
            <label>
              Requested service
              <select value={service} onChange={(e) => setService(e.target.value)}>
                {SERVICES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            {service === "Other" && (
              <label>
                Other service
                <input value={otherService} onChange={(e) => setOtherService(e.target.value)} required />
              </label>
            )}
            <label>
              Use case
              <textarea rows={4} value={useCase} onChange={(e) => setUseCase(e.target.value)} />
            </label>
            <button type="submit" className="primary">
              Create case and send invite
            </button>
            <p className={`form-result ${result.kind}`} aria-live="polite">
              {result.text}
            </p>
          </form>
        </div>
      </section>
    </div>
  );
}
