import { ApiError } from "@kuintessence/shared/browser";
import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";

function isForbidden(error: Error): boolean {
  return error instanceof ApiError && error.status === 403;
}

export function createQueryClient() {
  function recheckAccess(error: Error) {
    // A resource denial may be narrower than the workspace grant.
    if (!isForbidden(error)) return;
    void client.refetchQueries(
      { queryKey: ["me", "capabilities"], type: "active" },
      { cancelRefetch: false },
    );
  }

  const client = new QueryClient({
    queryCache: new QueryCache({
      onError(error, query) {
        const [root, name] = query.queryKey;
        if (root === "me" && name === "capabilities") return;
        recheckAccess(error);
      },
    }),
    mutationCache: new MutationCache({ onError: recheckAccess }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: (failureCount, error) => failureCount < 1 && !isForbidden(error),
        refetchOnWindowFocus: false,
      },
    },
  });
  // Grants can change in another administrator's session while this tab stays open.
  client.setQueryDefaults(["federation", "current-capabilities"], {
    refetchInterval: 15_000,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    retry: false,
  });
  return client;
}
