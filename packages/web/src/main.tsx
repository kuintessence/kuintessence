import { QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode, useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { removePreviousQuotaDrafts } from "./components/files/storage-quota-draft";
import { GlobalErrorPage } from "./components/GlobalErrorPage";
import { ThemeProvider } from "./components/ThemeProvider";
import "./lib/i18n";
import { useActiveOrganizationId } from "./lib/active-organization";
import { getAuthSessionKey, subscribeAuthState } from "./lib/auth";
import { ensureLocalSession } from "./lib/local-mode";
import { createQueryClient } from "./lib/query-client";
import { routeTree } from "./routeTree.gen";
import "./styles/app.css";

// Local mode (`kq gui`) injects a trusted token before the bundle runs; promote
// it to a session here so the very first render is authenticated (no /login
// bounce). No-op outside local mode — Server mode is unaffected.
ensureLocalSession();

const router = createRouter({
  routeTree,
  defaultErrorComponent: GlobalErrorPage,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

function SessionRouter() {
  const [queryClient] = useState(createQueryClient);
  useEffect(removePreviousQuotaDrafts, []);
  useEffect(() => () => queryClient.clear(), [queryClient]);
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

function Workspace() {
  const session = useSyncExternalStore(subscribeAuthState, getAuthSessionKey);
  const organizationId = useActiveOrganizationId();
  // Reset cached data and local state (open details, receipts, selected rows)
  // together. A late response can only update the previous session's client.
  return <SessionRouter key={JSON.stringify([session, organizationId])} />;
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root");

createRoot(rootElement).render(
  <StrictMode>
    <ThemeProvider>
      <Workspace />
    </ThemeProvider>
  </StrictMode>,
);
