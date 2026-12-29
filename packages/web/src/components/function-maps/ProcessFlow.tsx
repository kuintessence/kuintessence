import { InlineHelpfulFlow } from "helpful-flow";
import { useMemo, useSyncExternalStore } from "react";
import { FunctionMapIcon } from "./icons";
import { type FunctionMap, mapText } from "./model";
import type { MapPreferences } from "./preferences";

function subscribeToResize(update: () => void) {
  window.addEventListener("resize", update);
  return () => window.removeEventListener("resize", update);
}

function viewportLimit() {
  if (window.innerWidth < 768) return 0;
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
  const heightLimit = useSyncExternalStore(subscribeToResize, viewportLimit);
  // Approved destinations stay in the host. Only the detail dialog may navigate with scope.
  const nodes = useMemo(
    () =>
      model.nodes.map((node) => ({
        id: node.id,
        label: mapText(node.name, language),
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
  // The full workflow is portalled outside the map hidden by the mobile stylesheet.
  if (!heightLimit) return null;
  return (
    <InlineHelpfulFlow
      {...model.flowOptions}
      title={mapText(model.title, language)}
      locale={language}
      appearance={{ ...model.flowOptions?.appearance, grid: false }}
      // An open dialog already owns scrolling. A second height limit would open another panel.
      maxHeight={
        inDialog ? undefined : Math.min(360, heightLimit, model.flowOptions?.maxHeight ?? 360)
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
      renderNode={({ node }) => (
        <>
          {node.icon}
          <span data-map-node={node.id}>{node.label}</span>
        </>
      )}
      onSelect={(node) => {
        onSelect(node.id);
        return false;
      }}
    />
  );
}
