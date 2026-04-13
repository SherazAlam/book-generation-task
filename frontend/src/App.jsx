import { useCallback, useEffect, useRef, useState } from "react";
import { booksApi, downloadBookPdf, importBooksFile } from "./api/client.js";
import "./App.css";

const ATTRIBUTION = {
  name: "Sheraz Alam",
  email: "sherazrajpoot@gmail.com",
  org: "Media @ Marson company",
};

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "outline", label: "Outline" },
  { id: "chapters", label: "Chapters" },
  { id: "final", label: "Final draft" },
  { id: "logs", label: "Activity log" },
];

const STATUS_OPTIONS = [
  { value: "", label: "— (paused / empty)" },
  { value: "yes", label: "yes — waiting for notes" },
  { value: "no", label: "no — paused" },
  { value: "no_notes_needed", label: "no_notes_needed — proceed" },
];

function formatErr(e) {
  if (e?.details?.code) return `${e.message} (${e.details.code})`;
  return e?.message || "Error";
}

function syncSearchParams(bookId, activeTab, chapter) {
  const u = new URL(window.location.href);
  if (bookId) u.searchParams.set("book", bookId);
  else u.searchParams.delete("book");
  if (activeTab) u.searchParams.set("tab", activeTab);
  if (chapter) u.searchParams.set("chapter", String(chapter));
  else u.searchParams.delete("chapter");
  window.history.replaceState({}, "", `${u.pathname}${u.search}`);
}

export default function App() {
  const [books, setBooks] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [tab, setTab] = useState("overview");
  const [chapterFocus, setChapterFocus] = useState(null);
  const [logs, setLogs] = useState([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);
  const [urlReady, setUrlReady] = useState(false);

  const showToast = (msg, isErr) => {
    setToast({ msg, isErr });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 6000);
  };

  const refreshList = useCallback(async () => {
    const { books: list } = await booksApi.list();
    setBooks(list || []);
  }, []);

  const loadDetail = useCallback(async (id) => {
    if (!id) {
      setDetail(null);
      return;
    }
    const data = await booksApi.get(id);
    setDetail(data);
  }, []);

  const refreshLogs = useCallback(async () => {
    if (!selectedId) return;
    const { logs: list } = await booksApi.getLogs(selectedId);
    setLogs(list || []);
  }, [selectedId]);

  useEffect(() => {
    refreshList().catch((e) => showToast(formatErr(e), true));
  }, [refreshList]);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const bid = p.get("book");
    const tb = p.get("tab");
    const ch = p.get("chapter");
    if (bid) setSelectedId(bid);
    if (tb && TABS.some((x) => x.id === tb)) setTab(tb);
    if (ch) setChapterFocus(ch);
    setUrlReady(true);
  }, []);

  useEffect(() => {
    if (!urlReady) return;
    syncSearchParams(selectedId, tab, tab === "chapters" ? chapterFocus : null);
  }, [urlReady, selectedId, tab, chapterFocus]);

  useEffect(() => {
    if (tab !== "chapters" || !chapterFocus) return;
    const t = window.setTimeout(() => {
      document.getElementById(`chapter-${chapterFocus}`)?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }, 200);
    return () => window.clearTimeout(t);
  }, [tab, chapterFocus, detail]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    loadDetail(selectedId).catch((e) => showToast(formatErr(e), true));
  }, [selectedId, loadDetail]);

  useEffect(() => {
    if (tab !== "logs" || !selectedId) return;
    refreshLogs().catch((e) => showToast(formatErr(e), true));
  }, [tab, selectedId, refreshLogs]);

  const pollUntilIdle = useCallback(
    async (bookId) => {
      for (let i = 0; i < 120; i += 1) {
        await new Promise((r) => setTimeout(r, 2500));
        const d = await booksApi.get(bookId);
        if (!d.book?.processing_lock) {
          await refreshList();
          await loadDetail(bookId);
          showToast("AI task finished — data refreshed.");
          return;
        }
      }
      showToast("Still processing… refresh in a moment.", false);
    },
    [refreshList, loadDetail]
  );

  const run = async (fn) => {
    setBusy(true);
    try {
      await fn();
      await refreshList();
      if (selectedId) await loadDetail(selectedId);
      showToast("Saved.");
    } catch (e) {
      showToast(formatErr(e), true);
    } finally {
      setBusy(false);
    }
  };

  const runLlm = async (fn) => {
    setBusy(true);
    try {
      const r = await fn();
      if (r?.accepted || r?._status === 202) {
        showToast(
          r.message ||
            "Task started in the background. Check your email when it is ready — you can close this tab."
        );
        const bid = r.bookId || selectedId;
        if (bid) await pollUntilIdle(bid);
        else await refreshList();
        return;
      }
      await refreshList();
      if (selectedId) await loadDetail(selectedId);
      showToast("Done.");
    } catch (e) {
      showToast(formatErr(e), true);
    } finally {
      setBusy(false);
    }
  };

  const onCreate = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const title = fd.get("title")?.trim();
    if (!title) return showToast("Title is required.", true);
    await run(async () => {
      const ne = fd.get("notify_email")?.trim();
      const created = await booksApi.create({
        title,
        notes_on_outline_before: fd.get("notes_on_outline_before") || null,
        chapter_count: Number(fd.get("chapter_count")) || 5,
        notify_email: ne || null,
      });
      setSelectedId(created.id);
      setTab("outline");
    });
  };

  const onImport = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await run(async () => {
      const { created } = await importBooksFile(file);
      if (created?.[0]?.id) {
        setSelectedId(created[0].id);
        setTab("outline");
      }
    });
    e.target.value = "";
  };

  const book = detail?.book;
  const chapters = detail?.chapters || [];

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <h1 className="brand-title">Book Generation</h1>
          <p className="brand-sub">Outline → chapters → compile (human-in-the-loop)</p>
        </div>
      </header>

      {toast && (
        <div className={`toast ${toast.isErr ? "toast--err" : ""}`} role="status">
          {toast.msg}
        </div>
      )}

      <div className="layout">
        <aside className="sidebar">
          <div className="panel">
            <h2 className="panel-title">Books</h2>
            <button
              type="button"
              className="btn btn--ghost"
              disabled={busy}
              onClick={() => refreshList().catch((e) => showToast(formatErr(e), true))}
            >
              Refresh
            </button>
          </div>
          <ul className="book-list">
            {books.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  className={`book-pill ${selectedId === b.id ? "book-pill--active" : ""}`}
                  onClick={() => {
                    setSelectedId(b.id);
                    setTab("overview");
                  }}
                >
                  <span className="book-pill-title">{b.title}</span>
                  <span className="book-pill-meta">
                    {b.workflow_phase}
                    {b.processing_lock ? " · AI running…" : ""}
                  </span>
                </button>
              </li>
            ))}
            {!books.length && (
              <li className="muted">No books yet — create one or import a file.</li>
            )}
          </ul>

          <form className="create-form" onSubmit={onCreate}>
            <h2 className="panel-title">New book</h2>
            <label className="field">
              <span>Title</span>
              <input name="title" required placeholder="Working title" />
            </label>
            <label className="field">
              <span>Notes before outline</span>
              <textarea
                name="notes_on_outline_before"
                rows={3}
                placeholder="Required before generating outline (gate)"
              />
            </label>
            <label className="field">
              <span>Chapter count</span>
              <input name="chapter_count" type="number" min={1} max={100} defaultValue={5} />
            </label>
            <label className="field">
              <span>Notify email (review alerts)</span>
              <input
                name="notify_email"
                type="email"
                autoComplete="email"
                placeholder="Where to send “ready for review” emails"
              />
            </label>
            <p className="muted small">
              Optional. If empty, the server uses <code>SMTP_TO</code> from backend env.
            </p>
            <button className="btn btn--primary" type="submit" disabled={busy}>
              Create
            </button>
          </form>

          <div className="import-block">
            <h2 className="panel-title">Import spreadsheet</h2>
            <p className="muted small">
              .csv or .xlsx columns: title, notes_on_outline_before, notify_email, …
            </p>
            <label className="file-btn">
              <input type="file" accept=".csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={onImport} disabled={busy} />
              Choose file
            </label>
          </div>
        </aside>

        <main className="main">
          {!selectedId && (
            <div className="empty-main">
              <p>Select or create a book to edit the workflow.</p>
            </div>
          )}

          {selectedId && book && (
            <>
              <div className="tabs">
                {TABS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`tab ${tab === t.id ? "tab--active" : ""}`}
                    onClick={() => setTab(t.id)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {tab === "overview" && (
                <section className="section">
                  <h2>Overview</h2>
                  <dl className="kv">
                    <dt>Phase</dt>
                    <dd>{book.workflow_phase}</dd>
                    <dt>AI job</dt>
                    <dd>
                      {book.processing_lock
                        ? `Running (${book.processing_operation || "…"})`
                        : "Idle"}
                    </dd>
                    <dt>Notify email</dt>
                    <dd>{book.notify_email || "— (uses server default)"}</dd>
                    <dt>Output</dt>
                    <dd>{book.book_output_status || "—"}</dd>
                    {book.pause_reason && (
                      <>
                        <dt>Pause</dt>
                        <dd className="warn">{book.pause_reason}</dd>
                      </>
                    )}
                  </dl>
                  <form
                    key={`${book.id}-overview-${book.updated_at}`}
                    className="grid-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const fd = new FormData(e.target);
                      run(async () => {
                        await booksApi.patch(book.id, {
                          title: fd.get("title"),
                          chapter_count: Number(fd.get("chapter_count")),
                          notes_on_outline_before: fd.get("notes_on_outline_before") || null,
                          notify_email: fd.get("notify_email")?.trim() || null,
                        });
                      });
                    }}
                  >
                    <label className="field">
                      <span>Title</span>
                      <input name="title" defaultValue={book.title} />
                    </label>
                    <label className="field">
                      <span>Chapter count</span>
                      <input
                        name="chapter_count"
                        type="number"
                        min={1}
                        max={100}
                        defaultValue={book.chapter_count}
                      />
                    </label>
                    <label className="field field--full">
                      <span>Notes before outline</span>
                      <textarea
                        name="notes_on_outline_before"
                        rows={3}
                        defaultValue={book.notes_on_outline_before || ""}
                      />
                    </label>
                    <label className="field field--full">
                      <span>Notify email (review alerts)</span>
                      <input
                        name="notify_email"
                        type="email"
                        autoComplete="email"
                        placeholder="editor@example.com"
                        defaultValue={book.notify_email || ""}
                      />
                    </label>
                    <p className="muted small">
                      Save this form <strong>before</strong> starting an AI job, or the email may go to
                      the server default (<code>SMTP_TO</code>).
                    </p>
                    <div className="actions">
                      <button className="btn btn--primary" type="submit" disabled={busy}>
                        Save
                      </button>
                    </div>
                  </form>
                </section>
              )}

              {tab === "outline" && (
                <section className="section">
                  <h2>Outline stage</h2>
                  <p className="muted small">
                    Generate only works if <strong>notes before outline</strong> is set. Then set
                    status and approve to unlock chapters. Long AI runs happen in the background — you
                    will get an email when the outline is ready (and you can close this tab).
                  </p>
                  <div className="actions">
                    <button
                      className="btn btn--primary"
                      type="button"
                      disabled={busy || book.processing_lock}
                      onClick={() => runLlm(() => booksApi.generateOutline(book.id))}
                    >
                      Generate outline (LLM)
                    </button>
                  </div>
                  <form
                    key={`${book.id}-outline-${book.updated_at}`}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const fd = new FormData(e.target);
                      run(async () => {
                        await booksApi.patch(book.id, {
                          outline: fd.get("outline"),
                          notes_on_outline_after: fd.get("notes_on_outline_after") || null,
                          status_outline_notes: fd.get("status_outline_notes") || null,
                        });
                      });
                    }}
                  >
                    <label className="field field--full">
                      <span>Outline</span>
                      <textarea name="outline" rows={12} defaultValue={book.outline || ""} className="mono" />
                    </label>
                    <label className="field field--full">
                      <span>Notes after outline (for regeneration)</span>
                      <textarea
                        name="notes_on_outline_after"
                        rows={3}
                        defaultValue={book.notes_on_outline_after || ""}
                      />
                    </label>
                    <label className="field">
                      <span>status_outline_notes</span>
                      <select
                        name="status_outline_notes"
                        defaultValue={book.status_outline_notes || ""}
                      >
                        {STATUS_OPTIONS.map((o) => (
                          <option key={o.value || "empty"} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="actions">
                      <button className="btn" type="submit" disabled={busy}>
                        Save outline fields
                      </button>
                      <button
                        className="btn btn--secondary"
                        type="button"
                        disabled={busy || book.processing_lock}
                        onClick={() => runLlm(() => booksApi.regenerateOutline(book.id))}
                      >
                        Regenerate outline (needs notes after)
                      </button>
                      <button
                        className="btn btn--accent"
                        type="button"
                        disabled={busy}
                        onClick={() => run(() => booksApi.approveOutline(book.id))}
                      >
                        Approve outline → chapters
                      </button>
                    </div>
                  </form>
                </section>
              )}

              {tab === "chapters" && (
                <section className="section">
                  <h2>Chapters</h2>
                  <div className="actions">
                    <button
                      className="btn btn--primary"
                      type="button"
                      disabled={busy}
                      onClick={() => run(() => booksApi.initChapters(book.id))}
                    >
                      Init chapter rows
                    </button>
                  </div>
                  <ul className="chapter-list">
                    {chapters.map((ch) => (
                      <li key={ch.id} className="chapter-card" id={`chapter-${ch.chapter_index}`}>
                        <div className="chapter-head">
                          <h3>
                            Chapter {ch.chapter_index}
                            {ch.title ? ` — ${ch.title}` : ""}
                          </h3>
                          <div className="chapter-actions">
                            <button
                              type="button"
                              className="btn btn--small"
                              disabled={busy || book.processing_lock}
                              onClick={() =>
                                runLlm(() => booksApi.generateChapter(book.id, ch.chapter_index))
                              }
                            >
                              Generate
                            </button>
                            <button
                              type="button"
                              className="btn btn--small btn--secondary"
                              disabled={busy || book.processing_lock}
                              onClick={() =>
                                runLlm(() =>
                                  booksApi.regenerateChapter(book.id, ch.chapter_index)
                                )
                              }
                            >
                              Regenerate (status must be yes + notes)
                            </button>
                          </div>
                        </div>
                        <form
                          key={`${ch.id}-${ch.updated_at}`}
                          onSubmit={(e) => {
                            e.preventDefault();
                            const fd = new FormData(e.target);
                            run(async () => {
                              await booksApi.patchChapter(book.id, ch.chapter_index, {
                                chapter_notes: fd.get("chapter_notes") || null,
                                chapter_notes_status: fd.get("chapter_notes_status") || null,
                              });
                            });
                          }}
                        >
                          <label className="field">
                            <span>chapter_notes_status</span>
                            <select
                              name="chapter_notes_status"
                              defaultValue={ch.chapter_notes_status || ""}
                            >
                              {STATUS_OPTIONS.map((o) => (
                                <option key={`${ch.id}-${o.value || "empty"}`} value={o.value}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="field field--full">
                            <span>chapter_notes</span>
                            <textarea
                              name="chapter_notes"
                              rows={2}
                              defaultValue={ch.chapter_notes || ""}
                            />
                          </label>
                          <button className="btn" type="submit" disabled={busy}>
                            Save chapter meta
                          </button>
                        </form>
                        {ch.chapter_summary && (
                          <details className="details">
                            <summary>Stored summary (context for next chapter)</summary>
                            <pre className="mono">{ch.chapter_summary}</pre>
                          </details>
                        )}
                        {ch.content && (
                          <details className="details" open>
                            <summary>Content</summary>
                            <pre className="mono content-preview">{ch.content}</pre>
                          </details>
                        )}
                      </li>
                    ))}
                    {!chapters.length && (
                      <p className="muted">Run “Init chapter rows” after approving the outline.</p>
                    )}
                  </ul>
                </section>
              )}

              {tab === "final" && (
                <section className="section">
                  <h2>Final draft</h2>
                  <form
                    key={`${book.id}-final-${book.updated_at}`}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const fd = new FormData(e.target);
                      run(async () => {
                        await booksApi.patch(book.id, {
                          final_review_notes: fd.get("final_review_notes") || null,
                          final_review_notes_status: fd.get("final_review_notes_status") || null,
                        });
                      });
                    }}
                  >
                    <label className="field field--full">
                      <span>final_review_notes</span>
                      <textarea
                        name="final_review_notes"
                        rows={3}
                        defaultValue={book.final_review_notes || ""}
                      />
                    </label>
                    <label className="field">
                      <span>final_review_notes_status</span>
                      <select
                        name="final_review_notes_status"
                        defaultValue={book.final_review_notes_status || ""}
                      >
                        {STATUS_OPTIONS.map((o) => (
                          <option key={o.value || "empty"} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button className="btn" type="submit" disabled={busy}>
                      Save final review fields
                    </button>
                  </form>
                  <div className="actions">
                    <button
                      className="btn btn--accent"
                      type="button"
                      disabled={busy || book.processing_lock}
                      onClick={() => runLlm(() => booksApi.compile(book.id, { format: "txt" }))}
                    >
                      Compile final draft (LLM)
                    </button>
                    <button
                      className="btn btn--secondary"
                      type="button"
                      disabled={busy || !book.final_draft_text?.trim()}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await downloadBookPdf(book.id);
                          showToast("PDF downloaded.");
                        } catch (e) {
                          showToast(formatErr(e), true);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Download PDF
                    </button>
                  </div>
                  {book.final_draft_text && (
                    <label className="field field--full">
                      <span>Compiled draft ({book.final_draft_format || "txt"})</span>
                      <textarea
                        className="mono"
                        rows={16}
                        readOnly
                        value={book.final_draft_text}
                      />
                    </label>
                  )}
                </section>
              )}

              {tab === "logs" && (
                <section className="section">
                  <h2>Activity log</h2>
                  <p className="muted small">
                    Editor updates, chapter note changes, and AI completions (audit trail for
                    human-in-the-loop).
                  </p>
                  <form
                    className="log-add-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const fd = new FormData(e.target);
                      const msg = fd.get("log_message")?.trim();
                      if (!msg) return;
                      run(async () => {
                        await booksApi.addLogNote(book.id, msg);
                        e.target.reset();
                        await refreshLogs();
                      });
                    }}
                  >
                    <label className="field field--full">
                      <span>Add a note to the log</span>
                      <textarea name="log_message" rows={2} placeholder="e.g. Reviewed outline with stakeholder…" />
                    </label>
                    <button className="btn" type="submit" disabled={busy}>
                      Append note
                    </button>
                  </form>
                  <ul className="log-list">
                    {logs.map((log) => (
                      <li key={log.id} className="log-entry">
                        <div className="log-meta">
                          <span className="log-cat">{log.category}</span>
                          <time dateTime={log.created_at}>
                            {log.created_at
                              ? new Date(log.created_at).toLocaleString()
                              : ""}
                          </time>
                        </div>
                        <p className="log-msg">{log.message}</p>
                        {log.detail && (
                          <details className="log-detail">
                            <summary>Details</summary>
                            <pre className="mono">{log.detail}</pre>
                          </details>
                        )}
                      </li>
                    ))}
                    {!logs.length && (
                      <li className="muted">No log entries yet — edits and AI runs will appear here.</li>
                    )}
                  </ul>
                </section>
              )}
            </>
          )}
        </main>
      </div>

      <footer className="app-footer">
        <p className="attribution">
          Task made by{" "}
          <strong>{ATTRIBUTION.name}</strong> (
          <a href={`mailto:${ATTRIBUTION.email}`}>{ATTRIBUTION.email}</a>) for{" "}
          <strong>{ATTRIBUTION.org}</strong>.
        </p>
      </footer>
    </div>
  );
}
