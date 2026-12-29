import { InlineHelpfulFlow } from "helpful-flow";
import { useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { FunctionMapIcon } from "./icons";
import { type FunctionMap, mapText } from "./model";
import type { MapPreferences } from "./preferences";

function subscribeToResize(update: () => void) {
  window.addEventListener("resize", update);
  return () => window.removeEventListener("resize", update);
}

function viewportLimit() {
  if (window.innerWidth < 768) return "list" as const;
  return Math.floor(window.innerHeight * 0.46);
}

export function ProcessFlow({
  model,
  inDialog,
  language,
  appearance,
  onSelect,
}: {
  model: FunctionMap;
  inDialog: boolean;
  language: string;
  appearance: MapPreferences["appearance"];
  onSelect: (id: string) => void;
}) {
  const { t } = useTranslation();
  const heightLimit = useSyncExternalStore(subscribeToResize, viewportLimit);
  const list = heightLimit === "list";
  // Approved destinations stay in the host. Only the detail dialog may navigate with scope.
  const nodes = useMemo(
    () =>
      model.nodes.map((node) => ({
        id: node.id,
        label: mapText(node.name, language),
        description: mapText(node.summary ?? node.purpose, language),
        icon: <FunctionMapIcon name={node.icon} />,
      })),
    [model.nodes, language],
  );
  const edges = useMemo(
    () =>
      model.edges.map(({ source, target, label, dashed }) => ({
        source,
        target,
        label: mapText(label, language),
        dashed,
      })),
    [model.edges, language],
  );
  // The diagram and list both use the permission-filtered nodes and edges.
  const options = model.flowOptions;
  return (
    <InlineHelpfulFlow
      {...options}
      layout={list ? "list" : options?.layout}
      targetHeight={inDialog ? Math.max(520, options?.targetHeight ?? 0) : options?.targetHeight}
      title={mapText(model.title, language)}
      locale={language}
      appearance={{ ...options?.appearance, grid: false }}
      // An open dialog already owns scrolling. A second height limit would open another panel.
      maxHeight={
        inDialog || list ? undefined : Math.min(360, heightLimit, options?.maxHeight ?? 360)
      }
      nodes={nodes}
      edges={edges}
      showHeader={false}
      searchable={false}
      showViewToggle={false}
      renderFooter={() => null}
      classNames={{ inline: "function-map-process", panel: "function-map-process" }}
      tokens={{
        edge: `var(--${appearance.color})`,
        "edge-width": `${appearance.lineWidth}px`,
        "z-index": "49",
      }}
      animateEdges={appearance.flow}
      styles={{
        // A read-only scope may retain only the original request and its retry loop.
        inline: nodes.length === 1 ? { maxWidth: "22rem", marginInline: "auto" } : undefined,
        edge: { animationDuration: `${appearance.duration}s` },
      }}
      renderNode={({ node, view }) => (
        <span className="function-map-step">
          <span className="function-map-step-title">
            {node.icon}
            <span data-map-node={node.id}>{node.label}</span>
          </span>
          <span className="function-map-step-description">{node.description}</span>
          {view === "list" &&
            edges.map((edge) => {
              if (edge.target !== node.id) return null;
              const loop = edge.source === node.id;
              const source = nodes.find((item) => item.id === edge.source);
              if (!source) return null;
              // Helpful Flow already announces the same relationships via aria-describedby.
              return (
                <span
                  className="function-map-step-relation"
                  key={edge.source + edge.label}
                  aria-hidden="true"
                >
                  <span>{t(loop ? "functionMaps.stepLoop" : "functionMaps.stepFrom")}</span>
                  <span>
                    {loop
                      ? edge.label
                      : t("functionMaps.stepOrigin", {
                          source: source.label,
                          condition: edge.label,
                        })}
                  </span>
                </span>
              );
            })}
        </span>
      )}
      onSelect={(node) => {
        onSelect(node.id);
        return false;
      }}
    />
  );
}
