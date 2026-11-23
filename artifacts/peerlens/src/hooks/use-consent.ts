import { useAuth } from "@workspace/replit-auth-web";
import { getGetConsentQueryKey, useGetConsent } from "@workspace/api-client-react";

// Whether the signed-in user has agreed to the consent screen. The server
// keeps the real answer; this only decides what the page shows.
export function useConsent() {
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const q = useGetConsent({
    query: { enabled: isAuthenticated, queryKey: getGetConsentQueryKey(), retry: false },
  });
  return {
    isAuthenticated,
    isLoading: authLoading || (isAuthenticated && q.isLoading),
    isError: q.isError,
    refetch: q.refetch,
    hasConsented: isAuthenticated && !!q.data?.consentedAt,
  };
}
