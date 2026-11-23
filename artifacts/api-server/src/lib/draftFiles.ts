import { ObjectNotFoundError, ObjectStorageService } from "./objectStorage";

// Draft PDFs live only in the private part of object storage. There is no
// route that serves them back, and nothing here is ever put in a public folder.
const storage = new ObjectStorageService();

export const MAX_PDF_BYTES = 20 * 1024 * 1024;

export async function createPrivateUpload(): Promise<{ uploadUrl: string; storageKey: string }> {
  const uploadUrl = await storage.getObjectEntityUploadURL();
  return { uploadUrl, storageKey: storage.normalizeObjectEntityPath(uploadUrl) };
}

export type StoredFileCheck =
  | { ok: true; sizeBytes: number }
  | { ok: false; reason: "missing" | "too_large" | "not_pdf" };

// Looks at the file that actually arrived, not at what the browser claimed.
export async function checkStoredPdf(storageKey: string): Promise<StoredFileCheck> {
  let file;
  try {
    file = await storage.getObjectEntityFile(storageKey);
  } catch (error) {
    if (error instanceof ObjectNotFoundError) return { ok: false, reason: "missing" };
    throw error;
  }
  const [metadata] = await file.getMetadata();
  const sizeBytes = Number(metadata.size ?? 0);
  if (sizeBytes > MAX_PDF_BYTES) return { ok: false, reason: "too_large" };
  if (sizeBytes < 5) return { ok: false, reason: "not_pdf" };

  // Every PDF starts with "%PDF-" (a few have a little junk before it).
  const [head] = await file.download({ start: 0, end: Math.min(sizeBytes, 1024) - 1 });
  if (!head.includes("%PDF-")) return { ok: false, reason: "not_pdf" };
  return { ok: true, sizeBytes };
}

// The file's contents, or null if it is no longer in storage.
export async function downloadStoredFile(storageKey: string): Promise<Buffer | null> {
  try {
    const file = await storage.getObjectEntityFile(storageKey);
    const [contents] = await file.download();
    return contents;
  } catch (error) {
    if (error instanceof ObjectNotFoundError) return null;
    if ((error as { code?: number }).code === 404) return null;
    throw error;
  }
}

// Returns true if a file was deleted, false if it was already gone.
export async function deleteStoredFile(storageKey: string): Promise<boolean> {
  try {
    const file = await storage.getObjectEntityFile(storageKey);
    await file.delete();
    return true;
  } catch (error) {
    if (error instanceof ObjectNotFoundError) return false;
    if ((error as { code?: number }).code === 404) return false;
    throw error;
  }
}

export async function storedFileExists(storageKey: string): Promise<boolean> {
  try {
    await storage.getObjectEntityFile(storageKey);
    return true;
  } catch (error) {
    if (error instanceof ObjectNotFoundError) return false;
    throw error;
  }
}
