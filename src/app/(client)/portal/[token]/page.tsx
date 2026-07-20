"use client";

import { use, useEffect, useState } from "react";
import { api } from "@/components/client";

type PortalInfo = {
  company_name: string;
  company_number: string;
  service_requested: string;
  use_case: string;
  already_submitted: boolean;
};

const PREFILL = {
  contact_name: "Wise Safeguarding Team",
  contact_email: "safeguarding@wise.example",
  contact_role: "Safeguarding Operations Lead",
  regulatory_confirmation: "Wise Payments Limited is authorised for regulated payments/e-money activity in the UK.",
  use_case: "Safeguarding UK customer funds held as cash deposits with Barclays Bank PLC.",
  monthly_volume: "Safeguarding cash deposit account",
  monthly_value: "GBP operational safeguarding balances",
  average_transaction: "Customer funds received through Wise regulated payment services",
  customer_countries: "United Kingdom",
  nominated_account: "Barclays Bank PLC cash deposit safeguarding institution",
  supporting_notes:
    "Wise safeguards customer funds separately from its own funds. This Barclays relationship is limited to cash deposit safeguarding for the UK entity.",
};

export default function PortalPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [portal, setPortal] = useState<PortalInfo | null>(null);
  const [form, setForm] = useState({ ...PREFILL, company_name: "", company_number: "", consent: true });
  const [result, setResult] = useState("");

  useEffect(() => {
    api<PortalInfo>(`/api/portal/${encodeURIComponent(token)}`)
      .then((info) => {
        setPortal(info);
        setForm((prev) => ({
          ...prev,
          company_name: info.company_name,
          company_number: info.company_number,
        }));
        if (info.already_submitted) {
          setResult("This portal has already submitted data. You can submit again to update the case.");
        }
      })
      .catch((error) => setResult(error instanceof Error ? error.message : String(error)));
  }, [token]);

  function set<K extends keyof typeof form>(key: K) {
    return (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm((prev) => ({ ...prev, [key]: event.target.value }));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setResult("Submitting to compliance...");
    try {
      await api(`/api/portal/${encodeURIComponent(token)}/submit`, {
        method: "POST",
        body: JSON.stringify(form),
      });
      setResult("Submitted. Barclays has received the intake and the compliance agent has started its checks.");
    } catch (error) {
      setResult(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <main className="portal-shell">
      <section className="portal-intro">
        <p className="eyebrow">Barclays Financial Institutions KYB</p>
        <h1>{portal ? `${portal.company_name} intake` : "Client intake"}</h1>
        <p>
          {portal
            ? `${portal.service_requested}: ${portal.use_case}`
            : "Submit preliminary onboarding details for the compliance review. This portal is tokenized for the demo."}
        </p>
      </section>

      <form className="portal-form panel" onSubmit={submit}>
        <div className="form-grid">
          <label>
            Company name
            <input value={form.company_name} readOnly />
          </label>
          <label>
            Company number
            <input value={form.company_number} readOnly />
          </label>
          <label>
            Contact name
            <input value={form.contact_name} onChange={set("contact_name")} required />
          </label>
          <label>
            Contact email
            <input type="email" value={form.contact_email} onChange={set("contact_email")} required />
          </label>
          <label>
            Contact role
            <input value={form.contact_role} onChange={set("contact_role")} required />
          </label>
          <label>
            Regulatory confirmation
            <input value={form.regulatory_confirmation} onChange={set("regulatory_confirmation")} required />
          </label>
          <label className="wide">
            Requested use case
            <textarea rows={3} value={form.use_case} onChange={set("use_case")} required />
          </label>
          <label>
            Account purpose
            <input value={form.monthly_volume} onChange={set("monthly_volume")} required />
          </label>
          <label>
            Expected balance range
            <input value={form.monthly_value} onChange={set("monthly_value")} required />
          </label>
          <label>
            Funds source
            <input value={form.average_transaction} onChange={set("average_transaction")} required />
          </label>
          <label>
            Jurisdiction scope
            <input value={form.customer_countries} onChange={set("customer_countries")} required />
          </label>
          <label className="wide">
            Barclays relationship
            <input value={form.nominated_account} onChange={set("nominated_account")} />
          </label>
          <label className="wide">
            Supporting notes / documents
            <textarea rows={4} value={form.supporting_notes} onChange={set("supporting_notes")} />
          </label>
        </div>
        <label className="consent-line">
          <input
            type="checkbox"
            checked={form.consent}
            onChange={(event) => setForm((prev) => ({ ...prev, consent: event.target.checked }))}
          />
          <span>
            I confirm I am authorised to submit this information and consent to automated background checks for KYB
            review. Data will be treated confidentially and Barclays may contact us for more information.
          </span>
        </label>
        <div className="portal-actions">
          <button type="submit" className="primary">
            Submit to compliance
          </button>
          <span className="muted">{result}</span>
        </div>
      </form>
    </main>
  );
}
