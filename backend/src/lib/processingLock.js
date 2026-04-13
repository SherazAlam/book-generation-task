import { HttpError } from "../utils/httpError.js";

/**
 * Prevents overlapping LLM work for the same book (e.g. tab closed mid-request).
 * Uses a conditional Supabase update so only one job holds the lock.
 */
export async function acquireProcessingLock(supabase, bookId, operation) {
  const { data, error } = await supabase
    .from("books")
    .update({ processing_lock: true, processing_operation: operation })
    .eq("id", bookId)
    .eq("processing_lock", false)
    .select("id")
    .maybeSingle();

  if (error) throw new HttpError(500, error.message);
  return !!data;
}

export async function releaseProcessingLock(supabase, bookId) {
  await supabase
    .from("books")
    .update({ processing_lock: false, processing_operation: null })
    .eq("id", bookId);
}

export function processingConflict() {
  return new HttpError(
    409,
    "An AI task is already running for this book. Wait until it finishes before starting another.",
    { code: "PROCESSING" }
  );
}
