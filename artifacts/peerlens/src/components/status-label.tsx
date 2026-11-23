import type { DraftStatus } from "@workspace/api-client-react";
import { STATUS_LABEL } from "@/lib/format";
import { cn } from "@/lib/utils";

// Done means checking finished, nothing more. It is styled neutrally on purpose.
const STYLES: Record<DraftStatus, string> = {
  uploaded: "border-border text-muted-foreground",
  checking: "border-primary/40 text-primary bg-accent",
  done: "border-foreground/30 text-foreground",
  failed: "border-destructive/40 text-destructive bg-destructive/5",
};

export function StatusLabel({ status, testId }: { status: DraftStatus; testId?: string }) {
  return (
    <span
      data-testid={testId}
      className={cn("inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-[11px] uppercase tracking-[0.08em]", STYLES[status])}
    >
      {status === "checking" && <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />}
      {STATUS_LABEL[status]}
    </span>
  );
}
