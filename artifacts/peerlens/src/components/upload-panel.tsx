import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createDraft, getListDraftsQueryKey, requestDraftUpload } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";

const MAX_BYTES = 20 * 1024 * 1024;
const ONLY_PDF = "Only PDF files can be uploaded for now.";
const TOO_LARGE = "This file is larger than 20 MB.";
const GENERIC = "The upload did not finish. Please try again.";

function serverMessage(error: unknown): string | null {
  const data = (error as { data?: { error?: unknown } } | null)?.data;
  return typeof data?.error === "string" ? data.error : null;
}

export function UploadPanel({ onUploaded }: { onUploaded?: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    // Quick checks in the browser. The server checks the real file again.
    if (file.type !== "application/pdf" || !file.name.toLowerCase().endsWith(".pdf")) {
      setError(ONLY_PDF);
      return;
    }
    if (file.size > MAX_BYTES) {
      setError(TOO_LARGE);
      return;
    }

    setBusy(true);
    try {
      // 1. Ask the server for a private address for this file.
      const ticket = await requestDraftUpload({ filename: file.name, sizeBytes: file.size, contentType: file.type });
      // 2. Send the file straight to private storage.
      const sent = await fetch(ticket.uploadUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
      if (!sent.ok) throw new Error("upload failed");
      // 3. Tell the server it arrived, so it can create the draft.
      await createDraft({ uploadId: ticket.uploadId });
      await queryClient.invalidateQueries({ queryKey: getListDraftsQueryKey() });
      onUploaded?.();
    } catch (e) {
      setError(serverMessage(e) ?? GENERIC);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div data-testid="panel-upload">
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void upload(file);
        }}
        data-testid="input-upload-file"
      />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button className="rounded-sm" disabled={busy} onClick={() => input.current?.click()} data-testid="button-upload">
          {busy ? "Uploading…" : "Upload a draft"}
        </Button>
        <span className="text-sm text-muted-foreground">PDF only, up to 20 MB. Deleted within 24 hours.</span>
      </div>
      {error && (
        <p className="mt-3 text-sm text-destructive" role="alert" data-testid="text-upload-error">{error}</p>
      )}
    </div>
  );
}
