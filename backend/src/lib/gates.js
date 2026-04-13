const OUTLINE_STATUSES = new Set(["yes", "no", "no_notes_needed"]);
const CHAPTER_STATUSES = new Set(["yes", "no", "no_notes_needed"]);
const FINAL_STATUSES = new Set(["yes", "no", "no_notes_needed"]);

export function normalizeStatus(value, allowed) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim().toLowerCase();
  if (s === "") return null;
  if (!allowed.has(s)) return null;
  return s;
}

export function assertOutlineGateBeforeGeneration(book) {
  const notes = book.notes_on_outline_before;
  if (!notes || !String(notes).trim()) {
    return {
      ok: false,
      code: "OUTLINE_NOTES_REQUIRED",
      message:
        "notes_on_outline_before is required before generating an outline (human-in-the-loop gate).",
    };
  }
  return { ok: true };
}

export function assertOutlineProceedToChapters(book) {
  const s = normalizeStatus(book.status_outline_notes, OUTLINE_STATUSES);
  if (s === "yes") {
    return {
      ok: false,
      code: "OUTLINE_AWAITING_NOTES",
      message:
        "status_outline_notes is yes: add notes_on_outline_after and call POST .../outline/regenerate, or change status when satisfied.",
    };
  }
  if (s === "no_notes_needed") {
    return { ok: true };
  }
  if (s === "no" || s === null) {
    return {
      ok: false,
      code: "OUTLINE_PAUSED",
      message:
        "status_outline_notes is no or empty: workflow is paused until the editor sets a valid status.",
    };
  }
  return { ok: true };
}

export function assertChapterGenerateGate({ book, chapterIndex, prevChapter }) {
  if (book.workflow_phase !== "chapters") {
    return {
      ok: false,
      code: "WORKFLOW_PHASE",
      message: "Approve the outline and initialize chapters first (POST .../approve-outline, POST .../chapters/init).",
    };
  }
  if (!book.outline?.trim()) {
    return { ok: false, code: "NO_OUTLINE", message: "Outline is missing." };
  }
  if (chapterIndex > 1) {
    if (!prevChapter) {
      return {
        ok: false,
        code: "PREVIOUS_CHAPTER_MISSING",
        message: `Chapter ${chapterIndex - 1} does not exist yet.`,
      };
    }
    const ps = normalizeStatus(prevChapter.chapter_notes_status, CHAPTER_STATUSES);
    if (ps === "yes") {
      return {
        ok: false,
        code: "CHAPTER_AWAITING_NOTES",
        message: `Chapter ${chapterIndex - 1} has chapter_notes_status=yes: add chapter_notes and regenerate that chapter, or set no_notes_needed.`,
      };
    }
    if (ps === "no" || ps === null) {
      return {
        ok: false,
        code: "CHAPTER_PAUSED",
        message: `Chapter ${chapterIndex - 1} is paused (chapter_notes_status no or empty).`,
      };
    }
    if (ps !== "no_notes_needed") {
      return {
        ok: false,
        code: "CHAPTER_GATE",
        message: `Chapter ${chapterIndex - 1} must be marked no_notes_needed before generating the next chapter.`,
      };
    }
    if (!prevChapter.content?.trim()) {
      return {
        ok: false,
        code: "PREVIOUS_CHAPTER_EMPTY",
        message: `Chapter ${chapterIndex - 1} has no content yet.`,
      };
    }
  }
  return { ok: true };
}

export function assertCompileGate(book, chapters) {
  const expected = book.chapter_count || 5;
  if (chapters.length !== expected) {
    return {
      ok: false,
      code: "CHAPTER_COUNT",
      message: `Expected ${expected} chapter rows; found ${chapters.length}.`,
    };
  }
  for (const ch of chapters) {
    if (!ch.content?.trim()) {
      return {
        ok: false,
        code: "INCOMPLETE_CHAPTERS",
        message: `Chapter ${ch.chapter_index} has no content.`,
      };
    }
    const s = normalizeStatus(ch.chapter_notes_status, CHAPTER_STATUSES);
    if (s !== "no_notes_needed") {
      return {
        ok: false,
        code: "CHAPTER_NOT_APPROVED",
        message: `Chapter ${ch.chapter_index} must have chapter_notes_status=no_notes_needed before final compile.`,
      };
    }
  }

  const frs = normalizeStatus(book.final_review_notes_status, FINAL_STATUSES);
  const hasNotes = book.final_review_notes?.trim();
  if (frs === "no_notes_needed" || hasNotes) {
    return { ok: true };
  }
  if (frs === "yes") {
    return {
      ok: false,
      code: "FINAL_REVIEW_WAITING",
      message: "final_review_notes_status is yes: add final_review_notes or set no_notes_needed.",
    };
  }
  return {
    ok: false,
    code: "FINAL_REVIEW_PAUSED",
    message:
      "Compile requires final_review_notes_status=no_notes_needed OR non-empty final_review_notes.",
  };
}
