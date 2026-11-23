import { useAuth } from "@workspace/replit-auth-web";
import { getGetAdminStatusQueryKey, useGetAdminStatus } from "@workspace/api-client-react";

// Asks the server whether the signed-in user is an admin. The server makes the
// decision; this only controls what the page shows.
export function useIsAdmin() {
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const q = useGetAdminStatus({
    query: { enabled: isAuthenticated, queryKey: getGetAdminStatusQueryKey() },
  });
  return {
    isAuthenticated,
    isLoading: authLoading || (isAuthenticated && q.isLoading),
    isError: q.isError,
    isAdmin: isAuthenticated && q.data?.isAdmin === true,
  };
}
