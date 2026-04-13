import nodemailer from "nodemailer";

function getFrontendBase() {
  return (
    process.env.FRONTEND_URL?.replace(/\/$/, "") ||
    process.env.FRONTEND_ORIGIN?.replace(/\/$/, "") ||
    "http://localhost:5173"
  );
}

export function buildReviewUrl({ bookId, tab = "outline", chapterIndex = null }) {
  const base = getFrontendBase();
  const u = new URL(base);
  u.searchParams.set("book", bookId);
  u.searchParams.set("tab", tab);
  if (chapterIndex != null) u.searchParams.set("chapter", String(chapterIndex));
  return u.toString();
}

const KIND_COPY = {
  outline_generate: {
    subject: (title) => `Outline ready for review — ${title}`,
    headline: "Your book outline is ready",
    body: (title) =>
      `The AI finished generating an outline for <strong>${escapeHtml(
        title
      )}</strong>. Please review it in the app: check structure, set <em>status_outline_notes</em> (yes / no / no_notes_needed), then approve or regenerate with your notes.`,
  },
  outline_regenerate: {
    subject: (title) => `Outline updated — ${title}`,
    headline: "Your outline was revised",
    body: (title) =>
      `The outline for <strong>${escapeHtml(
        title
      )}</strong> was regenerated using your post-outline notes. Review the changes and continue the workflow when satisfied.`,
  },
  chapter_generate: {
    subject: (title, chapterIndex) => `Chapter ${chapterIndex} draft ready — ${title}`,
    headline: (chapterIndex) => `Chapter ${chapterIndex} is ready for your review`,
    body: (title, chapterIndex) =>
      `A new draft for <strong>Chapter ${chapterIndex}</strong> of <strong>${escapeHtml(
        title
      )}</strong> is available. Open the Chapters tab, read the draft, add notes if needed, and set <em>chapter_notes_status</em> before generating the next chapter.`,
  },
  chapter_regenerate: {
    subject: (title, chapterIndex) => `Chapter ${chapterIndex} revised — ${title}`,
    headline: (chapterIndex) => `Chapter ${chapterIndex} was revised`,
    body: (title, chapterIndex) =>
      `Chapter <strong>${chapterIndex}</strong> of <strong>${escapeHtml(
        title
      )}</strong> was updated from your editor notes. Please review the new version.`,
  },
  compile: {
    subject: (title) => `Final draft compiled — ${title}`,
    headline: "Your compiled book draft is ready",
    body: (title) =>
      `The final assembled draft for <strong>${escapeHtml(
        title
      )}</strong> is ready. Open the Final draft tab to read the full text and export if needed.`,
  },
};

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildHtml({ headline, bodyHtml, reviewUrl, bookTitle }) {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;background:#0c0e12;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#e8eaef;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0c0e12;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;background:#13161d;border:1px solid #2a3140;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="padding:24px 28px 8px;">
              <p style="margin:0;font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#9aa3b2;">Book Generation</p>
              <h1 style="margin:12px 0 0;font-size:22px;font-weight:600;color:#f3f4f6;">${headline}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 28px 20px;font-size:15px;line-height:1.55;color:#c9d0dc;">
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:0 28px 28px;" align="center">
              <a href="${reviewUrl}" style="display:inline-block;padding:14px 28px;background:#5b9cfa;color:#0c0e12;text-decoration:none;border-radius:10px;font-weight:600;font-size:15px;">Review in app</a>
            </td>
          </tr>
          <tr>
            <td style="padding:0 28px 24px;font-size:12px;line-height:1.5;color:#7b8494;">
              Book: <strong>${escapeHtml(bookTitle)}</strong><br/>
              If the button does not work, copy this link:<br/>
              <span style="word-break:break-all;color:#9aa3b2;">${escapeHtml(reviewUrl)}</span>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function isEmailConfigured() {
  return !!(process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_FROM?.trim());
}

function resolveRecipient(notifyEmail) {
  const custom = notifyEmail != null && String(notifyEmail).trim();
  if (custom) return custom;
  return (
    process.env.SMTP_TO?.trim() ||
    process.env.SMTP_USER?.trim() ||
    ""
  );
}

export async function sendReviewEmail({ kind, bookTitle, bookId, chapterIndex, notifyEmail }) {
  if (!isEmailConfigured()) {
    if (process.env.DEBUG_NOTIFY) {
      console.log("[email] skipped (SMTP not configured)", { kind, bookId });
    }
    return;
  }

  const to = resolveRecipient(notifyEmail);
  if (!to) {
    if (process.env.DEBUG_NOTIFY) {
      console.log("[email] skipped (no recipient: set book notify_email or SMTP_TO)", { kind, bookId });
    }
    return;
  }
  if (process.env.DEBUG_NOTIFY) {
    const usedBook =
      notifyEmail != null && String(notifyEmail).trim() ? "book.notify_email" : "SMTP_TO/SMTP_USER";
    console.log("[email] sending", { kind, bookId, to, usedBook });
  }
  const copy = KIND_COPY[kind];
  if (!copy) return;

  let tab = "outline";
  if (kind.startsWith("chapter")) tab = "chapters";
  if (kind === "compile") tab = "final";

  const reviewUrl = buildReviewUrl({
    bookId,
    tab,
    chapterIndex: kind.startsWith("chapter") ? chapterIndex : null,
  });

  const headline =
    typeof copy.headline === "function" ? copy.headline(chapterIndex) : copy.headline;
  const bodyHtml =
    typeof copy.body === "function"
      ? copy.body(bookTitle, chapterIndex)
      : copy.body(bookTitle);

  const subject =
    typeof copy.subject === "function"
      ? copy.subject(bookTitle, chapterIndex)
      : copy.subject(bookTitle);

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === "true",
    requireTLS: process.env.SMTP_SECURE !== "true",
    auth: process.env.SMTP_PASS
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      : undefined,
  });

  const html = buildHtml({ headline, bodyHtml, reviewUrl, bookTitle });

  await transporter.sendMail({
    from: process.env.SMTP_FROM,
    to,
    subject,
    text: `${headline}\n\n${reviewUrl}`,
    html,
  });
}
