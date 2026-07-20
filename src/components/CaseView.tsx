"use client";

import { useEffect, useRef, useState } from "react";
import type { CaseState } from "@/lib/types";
import { api, statusClass, statusLabel } from "./client";
import { isAgentWorking } from "./Console";

type CompanyInfo = {
  source_name: string;
  source_url: string;
  rows: { label: string; value: string }[];
};

export function CaseView({ kase, onChanged }: { kase: CaseState; onChanged: () => Promise<void> }) {
  const [companyInfo, setCompanyInfo] = useState<CompanyInfo | null>(null);
  const [companyInfoError, setCompanyInfoError] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<string | null>(null);
  const loadedCaseRef = useRef<string | null>(null);

  useEffect(() => {
    if (loadedCaseRef.current === kase.id) return;
    loadedCaseRef.current = kase.id;
    setCompanyInfo(null);
    setCompanyInfoError(null);
    api<CompanyInfo>(`/api/cases/${encodeURIComponent(kase.id)}/company-info`)
      .then((info) => setCompanyInfo(info))
      .catch((error) => setCompanyInfoError(error instanceof Error ? error.message : String(error)));
  }, [kase.id]);

  const agentWorking = isAgentWorking(kase);
  const latestTask = kase.agent_tasks?.[0] ?? null;
  const timeline = [...(kase.timeline ?? [])].reverse();
  const evidence = [...(kase.evidence ?? [])].reverse();

  async function runAgent() {
    setRunResult("Queuing agent run...");
    try {
      await api(`/api/cases/${encodeURIComponent(kase.id)}/run`, { method: "POST", body: "{}" });
      setRunResult(null);
      await onChanged();
    } catch (error) {
      setRunResult(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <section className="case-view">
      <div className="case-header panel">
        <div>
          <p className="eyebrow">{kase.id}</p>
          <h3>{kase.company_name}</h3>
          <p className="muted">
            {kase.company_number} - {kase.service_requested} - {kase.use_case}
          </p>
          <p className="small-note">
            <button className="ghost" onClick={runAgent} disabled={agentWorking || !kase.client_submission}>
              {agentWorking ? "Agent working..." : "Run agent"}
            </button>
            {!kase.client_submission && <span className="muted"> Awaiting client portal submission.</span>}
            {runResult && <span className="form-result error"> {runResult}</span>}
          </p>
        </div>
        {companyInfo?.source_url ? (
          <a className="small-note" href={companyInfo.source_url} target="_blank" rel="noreferrer">
            {companyInfo.source_name}
          </a>
        ) : (
          <span className="small-note" />
        )}
        <div className="company-info-strip">
          {companyInfoError && <p className="form-result error">{companyInfoError}</p>}
          {!companyInfo && !companyInfoError && <p className="muted empty-line">Loading Companies House data...</p>}
          {companyInfo && (
            <table>
              <thead>
                <tr>
                  {companyInfo.rows.map((row) => (
                    <th key={row.label}>{row.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  {companyInfo.rows.map((row) => (
                    <td key={row.label}>{row.value}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          )}
        </div>
      </div>

      <div className="single-grid">
        <section className="panel checklist-panel">
          <div className="panel-head">
            <h2>KYB Checklist</h2>
            <span className="small-note">Each answer is a validated 1-4 manifest value.</span>
          </div>
          <div className="checklist">
            <div className="checklist-header" aria-hidden="true">
              <span />
              <span>Criterion</span>
              <span>Answer</span>
              <span>Value</span>
              <span>Risk</span>
              <span>Status</span>
            </div>
            {kase.checklist.map((item) => (
              // Keyed by criteria id: React keeps the DOM node across polls,
              // so an open <details> stays open (the old innerHTML rewrite
              // collapsed it every refresh).
              <details className="check-item" key={item.criteria_id}>
                <summary className="check-summary">
                  <span className="check-name">{item.label}</span>
                  <span className="check-cell check-answer">{item.answer_code ?? "-"}</span>
                  <span className="check-cell check-value" title={item.answer_value}>
                    {item.answer_value}
                  </span>
                  <span className="check-cell check-risk">{item.risk_points ?? "-"}</span>
                  <span className={`status-chip ${statusClass(item.status)}`}>{statusLabel(item.status)}</span>
                </summary>
                <div className="check-detail">
                  <p className="check-question">{item.question}</p>
                  {item.justification && <p className="reason">{item.justification}</p>}
                  <div className="check-foot">
                    <span>Confidence {item.confidence}%</span>
                    <span>{item.regulation}</span>
                  </div>
                  <div className="evidence-tags">
                    {item.evidence_ids.map((id) => (
                      <a key={id} href={`#ev-${id}`} className="ev-tag">
                        {id}
                      </a>
                    ))}
                  </div>
                </div>
              </details>
            ))}
          </div>
        </section>
      </div>

      <div className="main-grid lower">
        <section className="panel">
          <div className="panel-head">
            <h2>Evidence</h2>
            <span className="small-note">Checklist answers cite records written by the agent API.</span>
          </div>
          <div className="evidence-graph">
            {evidence.map((ev) => (
              <article className="evidence-node" id={`ev-${ev.id}`} key={ev.id}>
                <div>
                  <span className="status-chip neutral">{ev.source_type}</span>
                  <h3>{ev.title}</h3>
                  <p>{ev.summary}</p>
                  <small>
                    Hash {ev.content_hash.slice(0, 16)} - {ev.created_at}
                  </small>
                </div>
                {ev.source_url && (
                  <a href={ev.source_url} target="_blank" rel="noreferrer">
                    Source
                  </a>
                )}
              </article>
            ))}
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Timeline</h2>
          </div>
          <div className="timeline">
            {agentWorking && (
              <article className="timeline-entry timeline-loading">
                <span>Now</span>
                <strong>
                  <span className="mini-spinner" aria-hidden="true" /> Agent working
                  <span className="loading-dots" aria-hidden="true" />
                </strong>
                <p>
                  {latestTask
                    ? `Task ${latestTask.id} is ${statusLabel(latestTask.status)}.`
                    : "Case is waiting for an agent task update."}
                </p>
              </article>
            )}
            {timeline.map((entry) => (
              <article className="timeline-entry" key={entry.id}>
                <span>{new Date(entry.at).toLocaleString()}</span>
                <strong>{entry.event}</strong>
                <p>{entry.detail}</p>
              </article>
            ))}
          </div>
        </section>
      </div>

      <section className="panel recommendation-panel">
        <div className="panel-head">
          <h2>Recommendation</h2>
        </div>
        <p className="recommendation">{kase.recommendation}</p>
        <div className="memo">{kase.agent_runs?.[0]?.memo ?? ""}</div>
      </section>
    </section>
  );
}
