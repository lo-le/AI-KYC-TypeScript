"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { AppState, CaseState } from "@/lib/types";
import { ACTIVE_AGENT_TASK_STATUSES, api, riskClass, statusLabel } from "./client";
import { CaseView } from "./CaseView";
import { NewCaseModal } from "./NewCaseModal";
import { DeleteCaseModal } from "./DeleteCaseModal";
import { Taskbar } from "./Taskbar";

const POLL_MS = 7_000;

export function isAgentWorking(kase: CaseState): boolean {
  const latestTask = kase.agent_tasks?.[0];
  return (
    (latestTask != null && ACTIVE_AGENT_TASK_STATUSES.has(latestTask.status)) ||
    kase.status === "agent_running" ||
    kase.status === "agent_task_queued"
  );
}

export function riskText(kase: CaseState): string {
  const risk = kase.risk;
  if (!risk || risk.score === null || risk.score === undefined) return risk?.band ?? "Unassessed";
  return `${risk.band} ${risk.score}`;
}

export default function Console() {
  const [state, setState] = useState<AppState | null>(null);
  const [currentCaseId, setCurrentCaseId] = useState<string | null>(null);
  const [showNewCase, setShowNewCase] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadState = useCallback(async () => {
    try {
      const next = await api<AppState>("/api/state");
      setState(next);
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => {
    loadState();
    const timer = setInterval(loadState, POLL_MS);
    return () => clearInterval(timer);
  }, [loadState]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowNewCase(false);
        setDeleteTarget(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const cases = useMemo(
    () => Object.values(state?.cases ?? {}).sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
    [state]
  );
  const currentCase = currentCaseId ? (state?.cases[currentCaseId] ?? null) : null;

  return (
    <>
      <Image className="anime-analyst" src="/anime-analyst.png" alt="Anime compliance analyst" width={280} height={280} unoptimized />
      <div className="app-shell">
        <aside className="sidebar">
          <div className="brand">
            <div className="mark">C</div>
            <div>
              <h1>Conduct KYB</h1>
              <p>Barclays FI KYB</p>
            </div>
          </div>

          <section className="panel compact queue-panel">
            <div className="panel-head">
              <h2>Case Queue</h2>
              <button className="ghost" onClick={loadState}>
                Refresh
              </button>
            </div>
            <div className="case-list">
              {loadError && <p className="form-result error">{loadError}</p>}
              {!cases.length && <p className="muted empty-line">No cases yet.</p>}
              {cases.map((kase) => (
                <div
                  key={kase.id}
                  className={`case-row-wrap ${kase.id === currentCaseId ? "active" : ""} ${isAgentWorking(kase) ? "agent-working" : ""}`}
                >
                  <button className="case-row" onClick={() => setCurrentCaseId(kase.id)}>
                    <span className="case-row-title">{kase.company_name}</span>
                    <span className="case-row-meta">{kase.service_requested}</span>
                    <span className={`status-chip ${riskClass(kase.risk?.band)}`}>{riskText(kase)}</span>
                    {isAgentWorking(kase) && (
                      <span className="case-row-loading">
                        <span className="mini-spinner" aria-hidden="true" /> Agent working
                        <span className="loading-dots" aria-hidden="true" />
                      </span>
                    )}
                  </button>
                  <button
                    className="case-delete-button"
                    title="Delete case"
                    onClick={() => setDeleteTarget({ id: kase.id, name: kase.company_name })}
                  >
                    DEL
                  </button>
                </div>
              ))}
              <button className="queue-new-case-button" onClick={() => setShowNewCase(true)}>
                + New case
              </button>
            </div>
          </section>
        </aside>

        <main className="workspace">
          <header className="topbar">
            <div>
              <p className="eyebrow">Manifest-validated agent API</p>
              <h2>{currentCase ? currentCase.company_name : "Barclays KYB Console"}</h2>
            </div>
          </header>

          {currentCase ? (
            <CaseView kase={currentCase} onChanged={loadState} />
          ) : (
            <section className="empty-workspace panel">
              <p className="eyebrow">No case selected</p>
              <h3>Create a case from the taskbar to send the client intake link.</h3>
              <p>Open the Wise inbox, follow the portal link, and submit the intake before running the agent.</p>
            </section>
          )}
        </main>
      </div>

      {showNewCase && (
        <NewCaseModal
          onClose={() => setShowNewCase(false)}
          onCreated={async () => {
            setCurrentCaseId(null);
            await loadState();
          }}
        />
      )}
      {deleteTarget && (
        <DeleteCaseModal
          target={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onDeleted={async () => {
            if (currentCaseId === deleteTarget.id) setCurrentCaseId(null);
            setDeleteTarget(null);
            await loadState();
          }}
        />
      )}

      <Taskbar
        kase={currentCase}
        agentWorking={currentCase ? isAgentWorking(currentCase) : false}
        onHome={() => setCurrentCaseId(null)}
        onNewCase={() => setShowNewCase(true)}
        statusLabel={statusLabel}
      />
    </>
  );
}
