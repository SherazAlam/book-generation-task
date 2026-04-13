import express from "express";
import multer from "multer";
import { getSupabase } from "../lib/supabase.js";
import {
  assertChapterGenerateGate,
  assertCompileGate,
  assertOutlineGateBeforeGeneration,
  assertOutlineProceedToChapters,
  normalizeStatus,
} from "../lib/gates.js";
import {
  compileFinalDraft,
  generateChapter,
  generateOutline,
  regenerateChapter,
  regenerateOutline,
  summarizeChapter,
} from "../lib/gemini.js";
import { appendBookLog, logBookFieldChanges, logChapterFieldChanges } from "../lib/bookLogs.js";
import { acquireProcessingLock, processingConflict, releaseProcessingLock } from "../lib/processingLock.js";
import { sendReviewEmail } from "../services/email.js";
import { streamFinalDraftPdf } from "../services/pdfExport.js";
import { notify } from "../services/notify.js";
import { HttpError } from "../utils/httpError.js";
import { parseSpreadsheetBuffer } from "../utils/parseSpreadsheet.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

const router = express.Router();

const OUTLINE = new Set(["yes", "no", "no_notes_needed"]);
const CH = new Set(["yes", "no", "no_notes_needed"]);
const FINAL = new Set(["yes", "no", "no_notes_needed"]);

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

async function loadBook(supabase, id) {
  const { data, error } = await supabase.from("books").select("*").eq("id", id).single();
  if (error?.code === "PGRST116") throw new HttpError(404, "Book not found");
  if (error) throw new HttpError(500, error.message);
  return data;
}

async function loadChapters(supabase, bookId) {
  const { data, error } = await supabase
    .from("chapters")
    .select("*")
    .eq("book_id", bookId)
    .order("chapter_index", { ascending: true });
  if (error) throw new HttpError(500, error.message);
  return data || [];
}

function buildSummariesText(chapters, upToIndex) {
  const parts = [];
  for (const ch of chapters) {
    if (ch.chapter_index >= upToIndex) break;
    if (ch.chapter_summary?.trim()) {
      parts.push(`Chapter ${ch.chapter_index} summary:\n${ch.chapter_summary.trim()}`);
    }
  }
  return parts.join("\n\n");
}

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from("books")
      .select(
        "id,title,workflow_phase,book_output_status,processing_lock,processing_operation,created_at,updated_at"
      )
      .order("created_at", { ascending: false });
    if (error) throw new HttpError(500, error.message);
    res.json({ books: data });
  })
);

router.post(
  "/import-from-file",
  upload.single("file"),
  asyncHandler(async (req, res) => {
    if (!req.file?.buffer) {
      throw new HttpError(400, "Multipart field 'file' with .csv or .xlsx is required");
    }
    const supabase = getSupabase();
    const rows = parseSpreadsheetBuffer(req.file.buffer, req.file.originalname || "");
    if (!rows.length) throw new HttpError(400, "No rows found in file");

    const created = [];
    for (const row of rows) {
      const title = row.title?.trim();
      if (!title) continue;
      const payload = {
        title,
        notes_on_outline_before: row.notes_on_outline_before || null,
        notes_on_outline_after: row.notes_on_outline_after || null,
        status_outline_notes: normalizeStatus(row.status_outline_notes, OUTLINE),
        chapter_count: Math.min(100, Math.max(1, parseInt(row.chapter_count, 10) || 5)),
        notify_email: row.notify_email?.trim() || null,
        workflow_phase: "draft",
        pause_reason: null,
      };
      const { data, error } = await supabase.from("books").insert(payload).select("*").single();
      if (error) throw new HttpError(500, error.message);
      await appendBookLog(supabase, data.id, {
        category: "import",
        message: "Book imported from spreadsheet",
        detail: `Title: ${data.title}`,
      });
      created.push(data);
    }

    if (!created.length) {
      throw new HttpError(400, "No valid rows: each row needs a non-empty 'title' column");
    }

    await notify({
      event: "books_imported",
      detail: `Imported ${created.length} book(s) from file`,
    });

    res.status(201).json({ created });
  })
);

router.post(
  "/",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const body = req.body || {};
    const title = String(body.title || "").trim();
    if (!title) throw new HttpError(400, "title is required");

    const notifyEmailRaw = body.notify_email != null ? String(body.notify_email).trim() : "";
    const payload = {
      title,
      notes_on_outline_before: body.notes_on_outline_before ?? null,
      notes_on_outline_after: body.notes_on_outline_after ?? null,
      status_outline_notes: normalizeStatus(body.status_outline_notes, OUTLINE),
      chapter_count: Math.min(100, Math.max(1, Number(body.chapter_count) || 5)),
      notify_email: notifyEmailRaw || null,
      workflow_phase: "draft",
      pause_reason: null,
    };

    const { data, error } = await supabase.from("books").insert(payload).select("*").single();
    if (error) throw new HttpError(500, error.message);
    await appendBookLog(supabase, data.id, {
      category: "system",
      message: "Book created",
      detail: `Title: ${data.title}`,
    });
    res.status(201).json(data);
  })
);

router.get(
  "/:id/logs",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    await loadBook(supabase, req.params.id);
    const { data, error } = await supabase
      .from("book_logs")
      .select("*")
      .eq("book_id", req.params.id)
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) throw new HttpError(500, error.message);
    res.json({ logs: data || [] });
  })
);

router.get(
  "/:id/export/pdf",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const book = await loadBook(supabase, req.params.id);
    if (!book.final_draft_text?.trim()) {
      throw new HttpError(400, "No final draft yet — compile the book first.");
    }
    streamFinalDraftPdf(res, { title: book.title, body: book.final_draft_text });
  })
);

router.post(
  "/:id/logs",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const book = await loadBook(supabase, req.params.id);
    const msg = String(req.body?.message || "").trim();
    if (!msg) throw new HttpError(400, "message is required");
    await appendBookLog(supabase, book.id, { category: "manual", message: msg });
    res.status(201).json({ ok: true });
  })
);

router.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const book = await loadBook(supabase, req.params.id);
    const chapters = await loadChapters(supabase, book.id);
    res.json({ book, chapters });
  })
);

router.patch(
  "/:id",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const book = await loadBook(supabase, req.params.id);
    const body = req.body || {};

    const patch = {};
    if (body.title !== undefined) patch.title = String(body.title).trim() || book.title;
    if (body.notes_on_outline_before !== undefined) {
      patch.notes_on_outline_before = body.notes_on_outline_before;
    }
    if (body.notes_on_outline_after !== undefined) patch.notes_on_outline_after = body.notes_on_outline_after;
    if (body.outline !== undefined) patch.outline = body.outline;
    if (body.status_outline_notes !== undefined) {
      patch.status_outline_notes = normalizeStatus(body.status_outline_notes, OUTLINE);
    }
    if (body.chapter_count !== undefined) {
      patch.chapter_count = Math.min(100, Math.max(1, Number(body.chapter_count) || book.chapter_count));
    }
    if (body.final_review_notes !== undefined) patch.final_review_notes = body.final_review_notes;
    if (body.final_review_notes_status !== undefined) {
      patch.final_review_notes_status = normalizeStatus(body.final_review_notes_status, FINAL);
    }
    if (body.book_output_status !== undefined) patch.book_output_status = body.book_output_status;
    if (body.pause_reason !== undefined) patch.pause_reason = body.pause_reason;
    if (body.notify_email !== undefined) {
      const ne = String(body.notify_email || "").trim();
      patch.notify_email = ne || null;
    }

    const { data, error } = await supabase
      .from("books")
      .update(patch)
      .eq("id", book.id)
      .select("*")
      .single();
    if (error) throw new HttpError(500, error.message);
    await logBookFieldChanges(supabase, book.id, book, data);
    res.json(data);
  })
);

router.post(
  "/:id/outline/generate",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const book = await loadBook(supabase, req.params.id);

    const gate = assertOutlineGateBeforeGeneration(book);
    if (!gate.ok) {
      await notify({
        event: "outline_blocked",
        bookId: book.id,
        title: book.title,
        detail: gate.message,
      });
      throw new HttpError(400, gate.message, { code: gate.code });
    }

    const gotLock = await acquireProcessingLock(supabase, book.id, "outline_generate");
    if (!gotLock) throw processingConflict();

    const bookId = book.id;
    res.status(202).json({
      accepted: true,
      bookId,
      operation: "outline_generate",
      message:
        "Outline generation started. You will receive an email when it is ready — you can close this page.",
    });

    void (async () => {
      const client = getSupabase();
      try {
        const b = await loadBook(client, bookId);
        const outline = await generateOutline({
          title: b.title,
          notesOnOutlineBefore: b.notes_on_outline_before,
        });
        const { error } = await client
          .from("books")
          .update({
            outline,
            workflow_phase: "outline_review",
            pause_reason: null,
          })
          .eq("id", bookId);
        if (error) throw new Error(error.message);
        const after = await loadBook(client, bookId);
        await sendReviewEmail({
          kind: "outline_generate",
          bookTitle: after.title,
          bookId,
          notifyEmail: after.notify_email,
        });
        await notify({
          event: "outline_ready",
          bookId,
          title: after.title,
          detail: "Outline generated; set status_outline_notes (yes / no / no_notes_needed).",
        });
        await appendBookLog(client, bookId, {
          category: "ai",
          message: "Outline generated by AI — review Outline tab",
        });
      } catch (e) {
        console.error(e);
        await client
          .from("books")
          .update({ pause_reason: e.message || String(e) })
          .eq("id", bookId);
      } finally {
        await releaseProcessingLock(client, bookId);
      }
    })();
  })
);

router.post(
  "/:id/outline/regenerate",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const book = await loadBook(supabase, req.params.id);
    if (!book.outline?.trim()) throw new HttpError(400, "No outline to regenerate");

    const notesAfter = book.notes_on_outline_after?.trim();
    if (!notesAfter) {
      throw new HttpError(400, "notes_on_outline_after is required to regenerate the outline");
    }

    const gotLock = await acquireProcessingLock(supabase, book.id, "outline_regenerate");
    if (!gotLock) throw processingConflict();

    const bookId = book.id;
    res.status(202).json({
      accepted: true,
      bookId,
      operation: "outline_regenerate",
      message:
        "Outline regeneration started. You will receive an email when it is ready — you can close this page.",
    });

    void (async () => {
      const client = getSupabase();
      try {
        const b = await loadBook(client, bookId);
        const outline = await regenerateOutline({
          title: b.title,
          currentOutline: b.outline,
          notesOnOutlineAfter: b.notes_on_outline_after?.trim(),
        });
        const { error } = await client
          .from("books")
          .update({ outline, pause_reason: null })
          .eq("id", bookId);
        if (error) throw new Error(error.message);
        const after = await loadBook(client, bookId);
        await sendReviewEmail({
          kind: "outline_regenerate",
          bookTitle: after.title,
          bookId,
          notifyEmail: after.notify_email,
        });
        await notify({ event: "outline_regenerated", bookId, title: after.title });
        await appendBookLog(client, bookId, {
          category: "ai",
          message: "Outline regenerated by AI from post-outline notes",
        });
      } catch (e) {
        console.error(e);
        await client
          .from("books")
          .update({ pause_reason: e.message || String(e) })
          .eq("id", bookId);
      } finally {
        await releaseProcessingLock(client, bookId);
      }
    })();
  })
);

router.post(
  "/:id/approve-outline",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const book = await loadBook(supabase, req.params.id);
    if (!book.outline?.trim()) throw new HttpError(400, "Outline is missing");

    const gate = assertOutlineProceedToChapters(book);
    if (!gate.ok) {
      book.pause_reason = gate.message;
      await supabase.from("books").update({ pause_reason: gate.message }).eq("id", book.id);
      await notify({
        event: "workflow_paused",
        bookId: book.id,
        title: book.title,
        detail: gate.message,
      });
      throw new HttpError(409, gate.message, { code: gate.code });
    }

    const { data, error } = await supabase
      .from("books")
      .update({
        workflow_phase: "chapters",
        pause_reason: null,
      })
      .eq("id", book.id)
      .select("*")
      .single();
    if (error) throw new HttpError(500, error.message);

    await notify({
      event: "outline_approved",
      bookId: book.id,
      title: book.title,
      detail: "Call POST .../chapters/init then generate chapters in order.",
    });
    await appendBookLog(supabase, book.id, {
      category: "editor",
      message: "Outline approved — workflow moved to chapter generation",
    });

    res.json(data);
  })
);

router.post(
  "/:id/chapters/init",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const book = await loadBook(supabase, req.params.id);
    if (book.workflow_phase !== "chapters") {
      throw new HttpError(400, "Approve outline first (workflow_phase must be chapters)");
    }

    await supabase.from("chapters").delete().eq("book_id", book.id);

    const rows = [];
    const n = book.chapter_count || 5;
    for (let i = 1; i <= n; i += 1) {
      rows.push({
        book_id: book.id,
        chapter_index: i,
        title: `Chapter ${i}`,
        content: null,
        chapter_summary: null,
        chapter_notes: null,
        chapter_notes_status: null,
      });
    }

    const { error } = await supabase.from("chapters").insert(rows);
    if (error) throw new HttpError(500, error.message);

    await appendBookLog(supabase, book.id, {
      category: "editor",
      message: `Chapter rows initialized (${n} slots)`,
    });

    const chapters = await loadChapters(supabase, book.id);
    res.json({ book, chapters });
  })
);

router.post(
  "/:id/chapters/:chapterIndex/generate",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const book = await loadBook(supabase, req.params.id);
    const chapterIndex = parseInt(req.params.chapterIndex, 10);
    if (Number.isNaN(chapterIndex) || chapterIndex < 1) {
      throw new HttpError(400, "Invalid chapter index");
    }

    const chapters = await loadChapters(supabase, book.id);
    const prev = chapters.find((c) => c.chapter_index === chapterIndex - 1) || null;
    const current = chapters.find((c) => c.chapter_index === chapterIndex);
    if (!current) throw new HttpError(404, "Chapter row not found — run POST .../chapters/init");

    const gate = assertChapterGenerateGate({ book, chapterIndex, prevChapter: prev });
    if (!gate.ok) {
      await supabase
        .from("books")
        .update({ pause_reason: gate.message })
        .eq("id", book.id);
      await notify({
        event: "chapter_generation_paused",
        bookId: book.id,
        title: book.title,
        detail: gate.message,
      });
      throw new HttpError(409, gate.message, { code: gate.code });
    }

    const gotLock = await acquireProcessingLock(
      supabase,
      book.id,
      `chapter_generate_${chapterIndex}`
    );
    if (!gotLock) throw processingConflict();

    const bookId = book.id;
    const chapterRowId = current.id;
    res.status(202).json({
      accepted: true,
      bookId,
      operation: `chapter_generate_${chapterIndex}`,
      message: `Chapter ${chapterIndex} generation started. You will receive an email when it is ready.`,
    });

    void (async () => {
      const client = getSupabase();
      try {
        const b = await loadBook(client, bookId);
        const chs = await loadChapters(client, bookId);
        const pr = chs.find((c) => c.chapter_index === chapterIndex - 1) || null;
        const cur = chs.find((c) => c.chapter_index === chapterIndex);
        if (!cur) throw new Error("Chapter row missing");
        const g = assertChapterGenerateGate({ book: b, chapterIndex, prevChapter: pr });
        if (!g.ok) throw new Error(g.message);

        const summariesText = buildSummariesText(chs, chapterIndex);
        const content = await generateChapter({
          bookTitle: b.title,
          outline: b.outline,
          chapterIndex,
          chapterCount: b.chapter_count,
          chapterTitleHint: cur.title,
          previousSummariesText: summariesText,
        });
        const summary = await summarizeChapter({
          bookTitle: b.title,
          chapterIndex,
          content,
        });
        const { error } = await client
          .from("chapters")
          .update({
            content,
            chapter_summary: summary,
            chapter_notes_status: null,
          })
          .eq("id", chapterRowId);
        if (error) throw new Error(error.message);
        const after = await loadBook(client, bookId);
        await sendReviewEmail({
          kind: "chapter_generate",
          bookTitle: after.title,
          bookId,
          chapterIndex,
          notifyEmail: after.notify_email,
        });
        await notify({
          event: "chapter_draft_ready",
          bookId,
          title: after.title,
          detail: `Chapter ${chapterIndex} generated; set chapter_notes_status.`,
        });
        await appendBookLog(client, bookId, {
          category: "ai",
          message: `Chapter ${chapterIndex} draft generated by AI`,
        });
      } catch (e) {
        console.error(e);
        await client
          .from("books")
          .update({ pause_reason: e.message || String(e) })
          .eq("id", bookId);
      } finally {
        await releaseProcessingLock(client, bookId);
      }
    })();
  })
);

router.post(
  "/:id/chapters/:chapterIndex/regenerate",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const book = await loadBook(supabase, req.params.id);
    const chapterIndex = parseInt(req.params.chapterIndex, 10);
    if (Number.isNaN(chapterIndex) || chapterIndex < 1) {
      throw new HttpError(400, "Invalid chapter index");
    }

    const chapters = await loadChapters(supabase, book.id);
    const current = chapters.find((c) => c.chapter_index === chapterIndex);
    if (!current) throw new HttpError(404, "Chapter not found");

    const st = normalizeStatus(current.chapter_notes_status, CH);
    if (st !== "yes") {
      throw new HttpError(400, "chapter_notes_status must be yes to regenerate with notes");
    }
    if (!current.chapter_notes?.trim()) {
      throw new HttpError(400, "chapter_notes is required when status is yes");
    }
    if (!current.content?.trim()) {
      throw new HttpError(400, "Chapter has no content to revise");
    }

    const gotLock = await acquireProcessingLock(
      supabase,
      book.id,
      `chapter_regenerate_${chapterIndex}`
    );
    if (!gotLock) throw processingConflict();

    const bookId = book.id;
    const chapterRowId = current.id;
    res.status(202).json({
      accepted: true,
      bookId,
      operation: `chapter_regenerate_${chapterIndex}`,
      message: `Chapter ${chapterIndex} revision started. You will receive an email when it is ready.`,
    });

    void (async () => {
      const client = getSupabase();
      try {
        const b = await loadBook(client, bookId);
        const chs = await loadChapters(client, bookId);
        const cur = chs.find((c) => c.chapter_index === chapterIndex);
        if (!cur) throw new Error("Chapter not found");
        const st2 = normalizeStatus(cur.chapter_notes_status, CH);
        if (st2 !== "yes" || !cur.chapter_notes?.trim() || !cur.content?.trim()) {
          throw new Error("Invalid chapter state for regeneration");
        }
        const summariesText = buildSummariesText(chs, chapterIndex);
        const content = await regenerateChapter({
          bookTitle: b.title,
          outline: b.outline,
          chapterIndex,
          chapterCount: b.chapter_count,
          previousSummariesText: summariesText,
          currentContent: cur.content,
          chapterNotes: cur.chapter_notes,
        });
        const summary = await summarizeChapter({
          bookTitle: b.title,
          chapterIndex,
          content,
        });
        const { error } = await client
          .from("chapters")
          .update({
            content,
            chapter_summary: summary,
            chapter_notes_status: null,
          })
          .eq("id", chapterRowId);
        if (error) throw new Error(error.message);
        const after = await loadBook(client, bookId);
        await sendReviewEmail({
          kind: "chapter_regenerate",
          bookTitle: after.title,
          bookId,
          chapterIndex,
          notifyEmail: after.notify_email,
        });
        await notify({
          event: "chapter_regenerated",
          bookId,
          title: after.title,
          detail: `Chapter ${chapterIndex} revised from editor notes.`,
        });
        await appendBookLog(client, bookId, {
          category: "ai",
          message: `Chapter ${chapterIndex} revised by AI from editor notes`,
        });
      } catch (e) {
        console.error(e);
        await client
          .from("books")
          .update({ pause_reason: e.message || String(e) })
          .eq("id", bookId);
      } finally {
        await releaseProcessingLock(client, bookId);
      }
    })();
  })
);

router.patch(
  "/:id/chapters/:chapterIndex",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const book = await loadBook(supabase, req.params.id);
    const chapterIndex = parseInt(req.params.chapterIndex, 10);
    if (Number.isNaN(chapterIndex)) throw new HttpError(400, "Invalid chapter index");

    const chapters = await loadChapters(supabase, book.id);
    const current = chapters.find((c) => c.chapter_index === chapterIndex);
    if (!current) throw new HttpError(404, "Chapter not found");

    const beforeSnapshot = { ...current };

    const body = req.body || {};
    const patch = {};
    if (body.chapter_notes !== undefined) patch.chapter_notes = body.chapter_notes;
    if (body.chapter_notes_status !== undefined) {
      patch.chapter_notes_status = normalizeStatus(body.chapter_notes_status, CH);
    }
    if (body.title !== undefined) patch.title = body.title;
    if (body.content !== undefined) patch.content = body.content;

    const { data, error } = await supabase
      .from("chapters")
      .update(patch)
      .eq("id", current.id)
      .select("*")
      .single();
    if (error) throw new HttpError(500, error.message);

    if (normalizeStatus(data.chapter_notes_status, CH) === "yes") {
      await notify({
        event: "chapter_notes_requested",
        bookId: book.id,
        title: book.title,
        detail: `Chapter ${chapterIndex}: editor flagged notes (yes).`,
      });
    }

    await logChapterFieldChanges(supabase, book.id, chapterIndex, beforeSnapshot, data);

    res.json(data);
  })
);

router.post(
  "/:id/compile",
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const book = await loadBook(supabase, req.params.id);
    const chapters = await loadChapters(supabase, book.id);

    const gate = assertCompileGate(book, chapters);
    if (!gate.ok) {
      await supabase.from("books").update({ pause_reason: gate.message }).eq("id", book.id);
      await notify({
        event: "compile_blocked",
        bookId: book.id,
        title: book.title,
        detail: gate.message,
      });
      throw new HttpError(409, gate.message, { code: gate.code });
    }

    const gotLock = await acquireProcessingLock(supabase, book.id, "compile");
    if (!gotLock) throw processingConflict();

    const bookId = book.id;
    const formatBody = String(req.body?.format || "txt").toLowerCase();
    res.status(202).json({
      accepted: true,
      bookId,
      operation: "compile",
      message:
        "Final compilation started. You will receive an email when the draft is ready — you can close this page.",
    });

    void (async () => {
      const client = getSupabase();
      try {
        const b = await loadBook(client, bookId);
        const chs = await loadChapters(client, bookId);
        const g = assertCompileGate(b, chs);
        if (!g.ok) throw new Error(g.message);

        const finalFormat = formatBody === "md" ? "md" : "txt";
        const draft = await compileFinalDraft({
          bookTitle: b.title,
          outline: b.outline,
          chapters: chs.map((c) => ({
            chapter_index: c.chapter_index,
            title: c.title,
            content: c.content,
          })),
        });
        const { error } = await client
          .from("books")
          .update({
            final_draft_text: draft,
            final_draft_format: finalFormat,
            workflow_phase: "completed",
            book_output_status: "ready",
            pause_reason: null,
          })
          .eq("id", bookId);
        if (error) throw new Error(error.message);
        const after = await loadBook(client, bookId);
        await sendReviewEmail({
          kind: "compile",
          bookTitle: after.title,
          bookId,
          notifyEmail: after.notify_email,
        });
        await notify({
          event: "final_draft_ready",
          bookId,
          title: after.title,
          detail: "Book compiled; final_draft_text available.",
        });
        await appendBookLog(client, bookId, {
          category: "ai",
          message: "Final draft compiled by AI — ready for export / review",
        });
      } catch (e) {
        console.error(e);
        await client
          .from("books")
          .update({ pause_reason: e.message || String(e) })
          .eq("id", bookId);
      } finally {
        await releaseProcessingLock(client, bookId);
      }
    })();
  })
);

export default router;
