import { useEffect } from "react";
import { useLocation } from "wouter";
import { ConsentGate } from "@/components/consent-gate";
import { AuthSkeleton } from "@/components/login-prompt";
import { usePageTitle } from "@/hooks/use-page-title";

// Uploading happens on the dashboard. This page only exists to show the
// consent screen first; once the user has agreed it sends them on.
function GoToDashboard() {
  const [, setLocation] = useLocation();
  useEffect(() => setLocation("/drafts", { replace: true }), [setLocation]);
  return <AuthSkeleton />;
}

export default function Upload() {
  usePageTitle("Upload a draft");
  return (
    <ConsentGate kicker="New check" title="Upload a draft">
      <GoToDashboard />
    </ConsentGate>
  );
}
