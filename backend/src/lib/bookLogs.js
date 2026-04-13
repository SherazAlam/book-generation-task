/**
 * Append-only audit trail for editor notes, status changes, and system events.
 */
export async function appendBookLog(supabase, bookId, { category, message, detail = null, meta = null }) {
  const payload = {
    book_id: bookId,
    category: category || "general",
    message: String(message).slice(0, 8000),
    detail: detail != null ? String(detail).slice(0, 32000) : null,
    meta,
  };
  const { error } = await supabase.from("book_logs").insert(payload);
  if (error) {
    console.warn("[book_logs] insert failed:", error.message);
  }
}

const BOOK_WATCH = [
  ["notes_on_outline_before", "notes before outline"],
  ["notes_on_outline_after", "notes after outline"],
  ["outline", "outline"],
  ["status_outline_notes", "status_outline_notes"],
  ["chapter_count", "chapter_count"],
  ["final_review_notes", "final review notes"],
  ["final_review_notes_status", "final_review_notes_status"],
  ["notify_email", "notify email"],
  ["title", "title"],
];

export async function logBookFieldChanges(supabase, bookId, before, after) {
  const changedKeys = BOOK_WATCH.filter(([k]) => before[k] !== after[k]).map(([k]) => k);
  if (!changedKeys.length) return;
  const labels = BOOK_WATCH.filter(([k]) => changedKeys.includes(k)).map(([, l]) => l);
  let detail = "";
  for (const [key, label] of BOOK_WATCH) {
    if (!changedKeys.includes(key)) continue;
    const v = after[key];
    if (v == null || v === "") continue;
    const s = String(v);
    detail += `\n--- ${label} ---\n${s.length > 2000 ? `${s.slice(0, 2000)}…` : s}\n`;
  }
  await appendBookLog(supabase, bookId, {
    category: "editor",
    message: `Book updated: ${labels.join(", ")}`,
    detail: detail.trim() || null,
  });
}

export async function logChapterFieldChanges(supabase, bookId, chapterIndex, before, after) {
  const changed = [];
  if (before.chapter_notes !== after.chapter_notes) changed.push("chapter_notes");
  if (before.chapter_notes_status !== after.chapter_notes_status) changed.push("chapter_notes_status");
  if (before.title !== after.title) changed.push("title");
  if (before.content !== after.content) changed.push("content");
  if (!changed.length) return;
  let detail = "";
  if (after.chapter_notes != null && String(after.chapter_notes).trim()) {
    detail += `Notes:\n${String(after.chapter_notes).slice(0, 4000)}\n`;
  }
  await appendBookLog(supabase, bookId, {
    category: "chapter",
    message: `Chapter ${chapterIndex} meta updated (${changed.join(", ")})`,
    detail: detail.trim() || null,
    meta: { chapter_index: chapterIndex },
  });
}

export function summarizeChange(label, prevVal, nextVal, maxLen = 400) {
  const a = prevVal == null ? "" : String(prevVal);
  const b = nextVal == null ? "" : String(nextVal);
  if (a === b) return null;
  const preview = b.length > maxLen ? `${b.slice(0, maxLen)}…` : b;
  return `${label} updated${preview.trim() ? ` → ${preview.replace(/\s+/g, " ").trim()}` : ""}`;
}
