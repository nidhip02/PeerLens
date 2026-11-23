import { format, formatDistanceToNow } from "date-fns";
import type { DraftStatus } from "@workspace/api-client-react";

export function formatDateTime(iso: string) {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "Unknown" : format(d, "d MMM yyyy, HH:mm");
}
export function formatRelative(iso: string) {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : formatDistanceToNow(d, { addSuffix: true });
}
export const STATUS_LABEL: Record<DraftStatus, string> = {
  uploaded: "Uploaded",
  checking: "Checking",
  done: "Done",
  failed: "Failed",
};
