import { PageShell, Note } from "@/components/page-shell";
import { usePageTitle } from "@/hooks/use-page-title";

export default function Admin() {
  usePageTitle("Admin");
  return (
    <PageShell kicker="Administration" title="Admin">
      <Note>Admin tools will appear here.</Note>
    </PageShell>
  );
}
