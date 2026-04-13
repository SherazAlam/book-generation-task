/**
 * MS Teams webhook + console. Add your own SMTP in a worker if needed.
 */
export async function notify({ event, bookId, title, detail }) {
  const payload = { event, bookId, title, detail, at: new Date().toISOString() };
  if (process.env.DEBUG_NOTIFY) {
    console.log("[notify]", JSON.stringify(payload));
  }

  const teamsUrl = process.env.TEAMS_WEBHOOK_URL?.trim();
  if (!teamsUrl) return;

  try {
    await fetch(teamsUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: `[BookGen] ${event}`,
        text: `${title || bookId}\n${detail || ""}`,
      }),
    });
  } catch (e) {
    console.warn("Teams webhook failed:", e.message);
  }
}
