"use client";

import type { CaseState } from "@/lib/types";
import { riskClass } from "./client";

type Props = {
  kase: CaseState | null;
  agentWorking: boolean;
  onHome: () => void;
  onNewCase: () => void;
  statusLabel: (status: string | null | undefined) => string;
};

export function Taskbar({ kase, agentWorking, onHome, onNewCase, statusLabel }: Props) {
  const risk = kase?.risk;
  const warningCount = risk ? (risk.pending_items ?? 0) + (risk.review_items ?? 0) + (risk.unknown_items ?? 0) : 0;
  const latestTask = kase?.agent_tasks?.[0] ?? null;

  return (
    <footer className="taskbar">
      <div className="taskbar-status">
        <div className="taskbar-cell risk-cell">
          <span className={`risk-light ${riskClass(risk?.band)}`} />
          <span>Risk</span>
          <strong>{risk?.score ?? "-"}</strong>
          <small>{risk ? (risk.band === "Unassessed" ? "Not assessed yet" : `${risk.band} risk`) : "Unassessed"}</small>
        </div>
        {warningCount > 0 && (
          <div className="taskbar-cell warning-cell">
            <span className="warning-sign">!</span>
            <strong>{warningCount} unknown/info</strong>
          </div>
        )}
        <div className="taskbar-cell">
          <span>Open</span>
          <strong>{kase ? (kase.missing_items?.length ?? 0) : "-"}</strong>
        </div>
        <div className="taskbar-cell">
          <span>State</span>
          <strong>{kase ? statusLabel(kase.status) : "No case"}</strong>
        </div>
        <div className="taskbar-cell">
          <span>Updated</span>
          <small>{kase ? `Updated ${new Date(kase.updated_at).toLocaleString()}` : "-"}</small>
        </div>
        <div className={`taskbar-cell ${agentWorking ? "agent-working" : ""}`}>
          <span>Agent API</span>
          <strong className={agentWorking ? "loading-text" : ""}>
            {latestTask ? statusLabel(latestTask.status) : "Idle"}
          </strong>
        </div>
      </div>
      <nav className="taskbar-actions" aria-label="Taskbar actions">
        <button className="taskbar-button" onClick={onHome}>
          Home
        </button>
        <button className="taskbar-button" onClick={() => window.open("/inbox", "_blank", "noreferrer")}>
          <span aria-hidden="true">[@]</span> Inbox
        </button>
        <button className="taskbar-button" onClick={onNewCase}>
          New Case
        </button>
        <button className="taskbar-button dormant">Phone</button>
        <button className="taskbar-button dormant">Settings</button>
        <button className="taskbar-button dormant">More</button>
      </nav>
    </footer>
  );
}
