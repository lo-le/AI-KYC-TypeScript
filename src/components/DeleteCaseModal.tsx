"use client";

import { useState } from "react";
import { api } from "./client";

type Props = {
  target: { id: string; name: string };
  onClose: () => void;
  onDeleted: () => Promise<void>;
};

export function DeleteCaseModal({ target, onClose, onDeleted }: Props) {
  const [result, setResult] = useState<{ text: string; kind: "" | "error" }>({ text: "", kind: "" });

  async function confirmDelete() {
    setResult({ text: "Deleting case...", kind: "" });
    try {
      await api(`/api/cases/${encodeURIComponent(target.id)}`, { method: "DELETE" });
      await onDeleted();
    } catch (error) {
      setResult({ text: error instanceof Error ? error.message : String(error), kind: "error" });
    }
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section className="modal-window panel compact warning-window">
        <div className="modal-titlebar">
          <h2>Delete Case</h2>
          <button className="window-button" onClick={onClose}>
            X
          </button>
        </div>
        <div className="modal-body">
          <p className="warning-copy">
            Delete {target.name || target.id}? This removes the case, inbox messages, submissions, evidence, checklist
            answers, agent tasks, and timeline entries.
          </p>
          <div className="modal-actions">
            <button className="danger-button" onClick={confirmDelete} autoFocus>
              Delete
            </button>
            <button className="secondary" onClick={onClose}>
              Cancel
            </button>
          </div>
          <p className={`form-result ${result.kind}`} aria-live="polite">
            {result.text}
          </p>
        </div>
      </section>
    </div>
  );
}
