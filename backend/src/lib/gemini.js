import { GoogleGenerativeAI } from "@google/generative-ai";
import { HttpError } from "../utils/httpError.js";

function getModel() {
  const key = process.env.GEMINI_API_KEY;
  if (!key?.trim()) {
    throw new HttpError(503, "GEMINI_API_KEY is not configured");
  }
  const modelName = process.env.GEMINI_MODEL?.trim() || "gemini-2.0-flash";
  const genAI = new GoogleGenerativeAI(key);
  return genAI.getGenerativeModel({ model: modelName });
}

async function generateText(prompt) {
  const model = getModel();
  const result = await model.generateContent(prompt);
  const text = result.response?.text?.();
  if (!text?.trim()) {
    throw new HttpError(502, "Empty response from Gemini");
  }
  return text.trim();
}

export async function generateOutline({ title, notesOnOutlineBefore }) {
  const prompt = `You are planning a non-fiction book.

Title: ${title}

Editor notes (must be respected): ${notesOnOutlineBefore}

Produce a clear outline only:
- Use markdown with ## for main parts and ### for sections.
- Include 5–12 major sections unless the notes specify otherwise.
- Do not write chapters yet; outline only.`;
  return generateText(prompt);
}

export async function regenerateOutline({ title, currentOutline, notesOnOutlineAfter }) {
  const prompt = `You are revising a book outline.

Title: ${title}

Current outline:
${currentOutline}

Editor feedback (must be incorporated):
${notesOnOutlineAfter}

Return the full revised outline in markdown (## / ###).`;
  return generateText(prompt);
}

export async function summarizeChapter({ bookTitle, chapterIndex, content }) {
  const prompt = `Book title: "${bookTitle}"

Summarize Chapter ${chapterIndex} in 2–4 short paragraphs for use as context when writing later chapters. Focus on plot points, arguments, and terminology introduced. Do not add new facts.

Chapter text:
${content}`;
  return generateText(prompt);
}

export async function generateChapter({
  bookTitle,
  outline,
  chapterIndex,
  chapterCount,
  chapterTitleHint,
  previousSummariesText,
}) {
  const hint = chapterTitleHint ? `Suggested section title: ${chapterTitleHint}\n` : "";
  const contextBlock = previousSummariesText
    ? `Chapter summaries so far (Chapters 1–${chapterIndex - 1}):\n${previousSummariesText}\n\n`
    : "";

  const prompt = `You are writing one chapter of a book.

Book title: ${bookTitle}

Full outline:
${outline}

${contextBlock}${hint}Write **Chapter ${chapterIndex} of ${chapterCount}** as continuous prose.
- Match tone and structure implied by the outline.
- Stay consistent with prior summaries; do not contradict them.
- Length: roughly 800–1500 words unless the outline implies otherwise.
- Start with a single line: # Chapter ${chapterIndex}: <short title>
- Then the chapter body in markdown.`;

  return generateText(prompt);
}

export async function regenerateChapter({
  bookTitle,
  outline,
  chapterIndex,
  chapterCount,
  previousSummariesText,
  currentContent,
  chapterNotes,
}) {
  const prompt = `Revise Chapter ${chapterIndex} of ${chapterCount} using editor feedback.

Book title: ${bookTitle}

Outline:
${outline}

Prior chapter summaries (for consistency):
${previousSummariesText || "None (first chapters)."}

Current chapter:
${currentContent}

Editor notes (must be addressed):
${chapterNotes}

Return the full revised chapter in markdown. Start with a line: # Chapter ${chapterIndex}: <short title>`;
  return generateText(prompt);
}

export async function compileFinalDraft({ bookTitle, outline, chapters }) {
  const body = chapters
    .map((c) => `## Chapter ${c.chapter_index}${c.title ? `: ${c.title}` : ""}\n\n${c.content || ""}`)
    .join("\n\n---\n\n");

  const prompt = `Assemble a polished book draft from the parts below. 
- Title page line at top: # ${bookTitle}
- Then a short preface (2–3 paragraphs) that reflects the outline.
- Then the chapters in order, preserving substance; light editing for flow only.

Outline (reference):
${outline}

Chapters:
${body}

Output plain markdown suitable for export to .txt or .docx.`;

  return generateText(prompt);
}
