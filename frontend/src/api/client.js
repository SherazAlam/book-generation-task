const API_BASE = import.meta.env.VITE_API_BASE ?? "";

function joinPath(path) {
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE}${p}`;
}

export async function apiJson(path, options = {}) {
  const { body, ...rest } = options;
  const headers = { ...options.headers };
  if (body !== undefined && !(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(joinPath(path), {
    ...rest,
    headers,
    body:
      body !== undefined && !(body instanceof FormData)
        ? JSON.stringify(body)
        : body,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(data?.error || res.statusText || "Request failed");
    err.status = res.status;
    err.details = data?.details;
    err.payload = data;
    throw err;
  }
  const payload =
    data && typeof data === "object" && !Array.isArray(data)
      ? { ...data }
      : { _value: data };
  payload._status = res.status;
  return payload;
}

export function importBooksFile(file) {
  const form = new FormData();
  form.append("file", file);
  return apiJson("/api/books/import-from-file", { method: "POST", body: form });
}

export async function downloadBookPdf(id) {
  const res = await fetch(joinPath(`/api/books/${id}/export/pdf`));
  if (!res.ok) {
    const text = await res.text();
    let msg = text;
    try {
      const j = JSON.parse(text);
      msg = j.error || msg;
    } catch {
      /* ignore */
    }
    throw new Error(msg || "PDF export failed");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `book-${String(id).slice(0, 8)}.pdf`;
  a.click();
  URL.revokeObjectURL(url);
}

export const booksApi = {
  list: () => apiJson("/api/books"),
  get: (id) => apiJson(`/api/books/${id}`),
  create: (body) => apiJson("/api/books", { method: "POST", body }),
  patch: (id, body) => apiJson(`/api/books/${id}`, { method: "PATCH", body }),
  generateOutline: (id) =>
    apiJson(`/api/books/${id}/outline/generate`, { method: "POST" }),
  regenerateOutline: (id) =>
    apiJson(`/api/books/${id}/outline/regenerate`, { method: "POST" }),
  approveOutline: (id) =>
    apiJson(`/api/books/${id}/approve-outline`, { method: "POST" }),
  initChapters: (id) =>
    apiJson(`/api/books/${id}/chapters/init`, { method: "POST" }),
  generateChapter: (id, chapterIndex) =>
    apiJson(`/api/books/${id}/chapters/${chapterIndex}/generate`, {
      method: "POST",
    }),
  regenerateChapter: (id, chapterIndex) =>
    apiJson(`/api/books/${id}/chapters/${chapterIndex}/regenerate`, {
      method: "POST",
    }),
  patchChapter: (id, chapterIndex, body) =>
    apiJson(`/api/books/${id}/chapters/${chapterIndex}`, {
      method: "PATCH",
      body,
    }),
  compile: (id, body) =>
    apiJson(`/api/books/${id}/compile`, { method: "POST", body: body ?? {} }),
  getLogs: (id) => apiJson(`/api/books/${id}/logs`),
  addLogNote: (id, message) =>
    apiJson(`/api/books/${id}/logs`, { method: "POST", body: { message } }),
};
