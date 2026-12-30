import { QueryClient } from "@tanstack/react-query";

export function createQueryClient() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: 1,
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
