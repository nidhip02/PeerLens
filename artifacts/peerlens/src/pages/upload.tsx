import { Link } from "wouter";
import { ConsentGate } from "@/components/consent-gate";
import { Note } from "@/components/page-shell";
import { usePageTitle } from "@/hooks/use-page-title";

export default function Upload() {
  usePageTitle("Upload a draft");
  return (
    <ConsentGate kicker="New check" title="Upload a draft">
      <div data-testid="panel-upload">
        <Note>Uploading drafts is not available yet. When it is, you will choose a PDF here.</Note>
        <Link href="/drafts" className="mt-6 inline-block text-sm text-primary underline underline-offset-2" data-testid="link-back-to-drafts">
          Back to my drafts
        </Link>
      </div>
    </ConsentGate>
  );
}
