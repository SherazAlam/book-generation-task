import PDFDocument from "pdfkit";

export function streamFinalDraftPdf(res, { title, body }) {
  const safe =
    (title || "book")
      .replace(/[/\\?%*:|"<>]/g, "")
      .trim()
      .slice(0, 80) || "book-draft";
  const filename = `${safe}.pdf`;
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);

  const doc = new PDFDocument({ margin: 50, size: "A4" });
  doc.pipe(res);
  doc.fontSize(18).text(title || "Untitled", { align: "center" });
  doc.moveDown(1.2);
  doc.fontSize(10).text(String(body || "").replace(/\r\n/g, "\n"), {
    align: "left",
    lineGap: 2,
  });
  doc.end();
}
