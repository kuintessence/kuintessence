import { FederationCurrentCapabilitiesSchema } from "@kuintessence/shared/federation";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { api } from "../../lib/api-client";
import { getAuthState, subscribeAuthState } from "../../lib/auth";
import { isLocalMode, useLocalCapabilities } from "../../lib/local-mode";
import { toCapabilitySet, useMeCapabilities } from "../../lib/platform-capabilities";
import { useMediaQuery } from "../../lib/use-media-query";
import { Button } from "../ui/button";
import { NativeSelect } from "../ui/native-select";
import { mapDestination, visibleMap } from "./access";
import { FUNCTION_MAPS } from "./catalog";
import { FunctionMapRegion } from "./FunctionMapRegion";
import { FunctionMapView } from "./FunctionMapView";
import { type MapNode, type MapRuntime, mapText } from "./model";

export { FUNCTION_MAPS };

// Destination panels own their form state and can mount after the route resolves.
function focusMapTarget(node: MapNode) {
  const destination = window.location.href;
  requestAnimationFrame(() => {
    const main = document.getElementById("main-content");
    if (!main || window.location.href !== destination) return;

    const focusEntry = () => {
      const target =
        main.querySelector<HTMLElement>(`[data-flow-target~="${node.id}"]:not(:disabled)`) ??
        main.querySelector<HTMLElement>(`[data-flow-fallback~="${node.id}"]`);
      if (!target) return false;
      // Give the destination a chance to reveal the intended tab or clear a stale filter.
      target.dispatchEvent(new CustomEvent("kq:flow-target", { detail: node.id }));
      const disclosure = target.closest("details");
      if (disclosure) disclosure.open = true;
      const entry = target.querySelector<HTMLElement>("[data-flow-entry]:not(:disabled)") ?? target;
      entry.focus({ preventScroll: true });
      entry.scrollIntoView({ block: "center", inline: "nearest" });
      return true;
    };

    if (focusEntry()) return;
    if (document.activeElement === document.body) main.focus({ preventScroll: true });
    if (document.activeElement !== main) return;

    // Stop waiting if the user moves on or the destination takes focus itself.
    const observer = new MutationObserver(() => {
      if (window.location.href !== destination || document.activeElement !== main || focusEntry()) {
        observer.disconnect();
      }
    });
    observer.observe(main, { childList: true, subtree: true });
    window.setTimeout(() => observer.disconnect(), 3000);
  });
}

export interface FunctionMapsProps {
  ids: readonly string[];
  runtime?: MapRuntime;
  onOpen?: (node: MapNode) => boolean;
  hiddenNodeIds?: readonly string[];
  /** Nested sections only open from a link to one of their own nodes. */
  section?: boolean;
}
export function FunctionMaps(props: FunctionMapsProps) {
  useSyncExternalStore(
    subscribeAuthState,
    () => `${getAuthState().revision}:${getAuthState().role}`,
    () => "",
  );
  const organizationId = useActiveOrganizationId();
  const location = useRouterState({ select: (state) => state.location });
  const search: Record<string, unknown> = location.search;
  const entry = JSON.stringify([
    location.pathname,
    location.hash,
    search.mapNode,
    search.mapView,
    search.mapExpanded,
  ]);
  const auth = getAuthState();
  if (!auth.isAuthenticated) return null;
  // Scope changes reset selection and explanation before another organization's data can render.
  return <ScopedMaps key={`${organizationId}:${auth.revision}:${auth.role}:${entry}`} {...props} />;
}
function ScopedMaps({ ids, runtime, onOpen, hiddenNodeIds = [], section }: FunctionMapsProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useRouterState({ select: (state) => state.location });
  const search: Record<string, unknown> = location.search;
  const auth = getAuthState();
  const organizationId = useActiveOrganizationId();
  const local = isLocalMode();
  const localCapabilities = useLocalCapabilities();
  const platform = useMeCapabilities(auth.isAuthenticated && !local);
  const models = FUNCTION_MAPS.filter((model) => ids.includes(model.id)).map((model) => ({
    ...model,
    nodes: model.nodes.filter((node) => !hiddenNodeIds.includes(node.id)),
  }));
  const needsFederation = models.some((model) =>
    model.nodes.some((node) => node.route.startsWith("/federation#")),
  );
  const checkFederation = needsFederation && !!organizationId && auth.isAuthenticated && !local;
  const federation = useQuery({
    queryKey: ["federation", "current-capabilities", organizationId, auth.revision],
    enabled: checkFederation,
    queryFn: async ({ signal }) =>
      FederationCurrentCapabilitiesSchema.parse(
        (
          await api.get<{ data: unknown }>(
            "/federation/capabilities",
            { organizationId: organizationId ?? "", authRevision: auth.revision },
            signal,
          )
        ).data,
      ),
    retry: false,
  });
  const grants =
    checkFederation && !federation.isError && federation.data?.orgId === organizationId
      ? federation.data.effectiveCapabilities
      : [];
  const access = {
    role: auth.role,
    local,
    localCapabilities,
    platform: toCapabilitySet(platform.data),
    federation: new Set(grants),
    ready: local ? !!localCapabilities : platform.status === "ready",
  };
  const mobile = useMediaQuery("(max-width: 767px)");
  const allowed = models.filter((model) => {
    if (mobile && model.type !== "process") return false;
    const visible = visibleMap(model, access);
    if (model.type === "process") return visible.edges.length > 0;
    return visible.nodes.length > 0;
  });
  const [chosen, setChosen] = useState(() => {
    const target = models.find((model) => model.nodes.some((node) => node.id === search.mapNode));
    return target?.id ?? models.find((model) => model.type === "process")?.id ?? ids[0];
  });
  const model = allowed.find((item) => item.id === chosen) ?? allowed[0];
  if (!model) {
    if (platform.status !== "error" && !(checkFederation && federation.isError)) return null;
    return (
      <div role="alert" className="flex flex-wrap items-center gap-1 text-sm text-status-failed">
        {t("functionMaps.permissionFailed")}
        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={() => {
            if (platform.status === "error") platform.retry();
            if (checkFederation && federation.isError) void federation.refetch();
          }}
        >
          {t("common.retry")}
        </Button>
      </div>
    );
  }
  const graph = visibleMap(
    model.id === "G05" && runtime?.nodes
      ? {
          ...model,
          nodes: runtime.nodes,
          edges: runtime.edges ?? [],
        }
      : model,
    access,
  );
  const target = graph.nodes.find((node) => node.id === search.mapNode);
  const pageLink =
    !section &&
    search.mapNode === undefined &&
    (search.mapView === "diagram" || search.mapExpanded === true || search.mapExpanded === "true");
  return (
    <FunctionMapRegion
      key={ids.join("+")}
      page={ids.join("+")}
      title={mapText(model.title, i18n.language)}
      selector={
        allowed.length > 1 ? (
          <NativeSelect
            aria-label={t("functionMaps.choose")}
            value={model.id}
            onChange={(event) => setChosen(event.target.value)}
            className="max-w-full font-medium sm:max-w-md"
          >
            {allowed.map((item) => (
              <option key={item.id} value={item.id}>
                {mapText(item.title, i18n.language)}
              </option>
            ))}
          </NativeSelect>
        ) : null
      }
      type={model.type}
      initiallyOpen={!!target || pageLink}
    >
      {(openDestination, initialVisit) => (
        <section aria-label={t("functionMaps.portal")} data-function-maps={ids.join(" ")}>
          {checkFederation && (federation.isPending || federation.isError) ? (
            <p role="status" className="mb-2 text-sm text-muted-foreground">
              {t("functionMaps.partialAccess")}
            </p>
          ) : null}
          <FunctionMapView
            key={`${model.id}:${graph.nodes.map((node) => node.id).join(",")}`}
            model={graph}
            embedded
            inDialog
            initialNodeId={initialVisit ? target?.id : undefined}
            language={i18n.language}
            runtime={model.type === "runtime" ? runtime : undefined}
            onOpen={(node) => {
              openDestination();
              const handled = onOpen?.(node);
              const destination = mapDestination(node, location.search);
              const samePage =
                destination.to === location.pathname && destination.hash === location.hash;
              if (handled || samePage) {
                focusMapTarget(node);
              } else {
                void navigate(destination).then(() => focusMapTarget(node));
              }
            }}
          />
        </section>
      )}
    </FunctionMapRegion>
  );
}
