import { Link } from "wouter";
import { PageShell, Note } from "@/components/page-shell";
import { usePageTitle } from "@/hooks/use-page-title";

export default function NotFound() {
  usePageTitle("Page not found");
  return (
    <PageShell kicker="Error 404" title="Page not found">
      <Note>There is no page at this address. It may have moved, or the link may be mistyped.</Note>
      <Link href="/" data-testid="link-return-home" className="mt-6 inline-block text-sm font-medium text-primary underline-offset-4 hover:underline">Return to the home page</Link>
    </PageShell>
  );
}
