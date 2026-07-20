"use client";

import { useCallback, useEffect, useState } from "react";
import type { AppState, InboxMessage } from "@/lib/types";
import { api } from "@/components/client";

const POLL_MS = 5_000;

export default function InboxPage() {
  const [messages, setMessages] = useState<InboxMessage[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const state = await api<AppState>("/api/state");
      setMessages(state.inbox ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <main className="mail-shell">
      <header className="mail-header">
        <div>
          <p className="eyebrow">Simulated client inbox</p>
          <h1>Wise onboarding mailbox</h1>
          <p>
            Emails sent by Barclays KYB arrive here. This is the client&apos;s side of the demo, separate from the
            compliance console.
          </p>
        </div>
        <a className="secondary link-button" href="/" target="_blank" rel="noreferrer">
          Open compliance console
        </a>
      </header>
      <section className="panel inbox-page-panel">
        <div className="panel-head">
          <h2>Inbox</h2>
          <button className="ghost" onClick={load}>
            Refresh
          </button>
        </div>
        <div className="inbox-list">
          {error && <p className="muted empty-line">{error}</p>}
          {messages !== null && !messages.length && (
            <p className="muted empty-line">
              No client emails yet. Create a case in the compliance console and send the invite.
            </p>
          )}
          {(messages ?? []).map((message) => (
            <article className="message mail-message" key={message.id}>
              <div className="message-top">
                <strong>{message.subject}</strong>
                <span>{new Date(message.created_at).toLocaleString()}</span>
              </div>
              <p className="muted">To: {message.recipient_email}</p>
              <pre>{message.body}</pre>
              {message.portal_link && (
                <a className="portal-link" href={message.portal_link} target="_blank" rel="noreferrer">
                  Open secure KYB portal
                </a>
              )}
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}
