import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "../../lib/use-media-query";
import { switchEdges, VERTICAL_NODE_WIDTH, yamlToGraph } from "../../lib/yaml-graph-sync";
import { useFluentAppearance } from "../ThemeProvider";

const NODE_HEIGHT = 69;

export function WorkflowReviewGraph({
  yaml,
  selectedNodeId,
  onNodeSelect,
  mode = "compact",
}: {
  yaml: string;
  selectedNodeId?: string | null;
  onNodeSelect?: (nodeId: string) => void;
  mode?: "compact" | "fill" | "resizable";
}) {
  const { t } = useTranslation();
  const narrow = useMediaQuery("(max-width: 639px)");
  const vertical = useFluentAppearance() && narrow;
  const parsed = useMemo(() => yamlToGraph(yaml, vertical), [yaml, vertical]);
  if (!parsed.ok || parsed.graph.nodes.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
        {t("workflows.creation.review.graphEmpty")}
      </div>
    );
  }

  const nodeWidth = vertical ? VERTICAL_NODE_WIDTH : 198;
  const padding = vertical ? 10 : 24;
  const nodes = parsed.graph.nodes;
  const branches = switchEdges(
    nodes.map((node) => node.data.raw),
    parsed.graph.edges,
  );
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const width = Math.max(...nodes.map((node) => node.position.x + nodeWidth)) + padding * 2;
  const height = Math.max(...nodes.map((node) => node.position.y + NODE_HEIGHT)) + padding * 2;

  return (
    <div
      className={`kq-review-graph flex justify-center border-border ${
        mode === "fill"
          ? "h-44 overflow-hidden sm:h-56 lg:h-full lg:min-h-96"
          : mode === "resizable"
            ? "h-64 min-h-52 max-h-[70vh] resize-y overflow-hidden"
            : "h-56 overflow-hidden"
      }`}
      data-testid="workflow-review-graph"
    >
      <svg
        aria-label={t("workflows.creation.review.graphTitle")}
        className="block h-full max-w-full"
        style={
          vertical
            ? {
                height: "auto",
                alignSelf: "start",
                minWidth: width > 360 ? width : undefined,
                aspectRatio: `${width} / ${Math.max(height, 176)}`,
              }
            : undefined
        }
        height="100%"
        preserveAspectRatio="xMidYMid meet"
        role={onNodeSelect ? "group" : "img"}
        viewBox={`0 0 ${width} ${Math.max(height, 176)}`}
        width={width}
      >
        <defs>
          <marker
            id="review-arrow"
            markerHeight="8"
            markerWidth="8"
            orient="auto"
            refX="7"
            refY="4"
          >
            <path d="M0,0 L8,4 L0,8 Z" className="fill-brand" />
          </marker>
        </defs>
        {[...parsed.graph.edges, ...branches].map((edge) => {
          const source = nodeById.get(edge.source);
          const target = nodeById.get(edge.target);
          if (!source || !target) return null;
          const x1 = source.position.x + padding + (vertical ? nodeWidth / 2 : nodeWidth);
          const y1 = source.position.y + padding + (vertical ? NODE_HEIGHT : NODE_HEIGHT / 2);
          const x2 = target.position.x + padding + (vertical ? nodeWidth / 2 : 0);
          const y2 = target.position.y + padding + (vertical ? 0 : NODE_HEIGHT / 2);
          const curve = Math.max(40, Math.abs(x2 - x1) / 2);
          return (
            <path
              key={edge.id}
              d={
                vertical
                  ? `M ${x1} ${y1} L ${x2} ${y2}`
                  : `M ${x1} ${y1} C ${x1 + curve} ${y1}, ${x2 - curve} ${y2}, ${x2} ${y2}`
              }
              className="fill-none stroke-brand"
              markerEnd="url(#review-arrow)"
              strokeDasharray={edge.id.startsWith("branch:") ? "5 4" : undefined}
              strokeWidth="1.5"
            />
          );
        })}
        {nodes.map((node) => {
          const x = node.position.x + padding;
          const y = node.position.y + padding;
          return (
            <g key={node.id} data-testid={`workflow-review-node-${node.id}`}>
              <rect
                x={x}
                y={y}
                width={nodeWidth}
                height={NODE_HEIGHT}
                rx="8"
                className={
                  selectedNodeId === node.id
                    ? "fill-brand-soft stroke-brand"
                    : "fill-card stroke-border"
                }
                strokeWidth={selectedNodeId === node.id ? "2" : "1.5"}
              />
              <foreignObject x={x + 12} y={y + 7} width={nodeWidth - 24} height={20}>
                <div
                  title={node.data.name}
                  className="truncate text-xs fluent:text-base/5 font-semibold text-foreground"
                >
                  {node.data.name}
                </div>
              </foreignObject>
              <foreignObject x={x + 12} y={y + 28} width={nodeWidth - 24} height={39}>
                <div className="truncate text-[10px] leading-4 text-muted-foreground fluent:text-xs">
                  {t(`workflow.editor.nodeTypes.${node.data.kind}`, {
                    defaultValue: node.data.kind,
                  })}
                </div>
                <div
                  className="truncate font-mono text-[9px] leading-4 text-muted-foreground fluent:text-xs"
                  title={node.id}
                >
                  {node.id}
                </div>
              </foreignObject>
              {onNodeSelect &&
              (node.type === "Script" || node.type === "SoftwareUsecaseComputing") ? (
                <foreignObject x={x} y={y} width={nodeWidth} height={NODE_HEIGHT}>
                  <button
                    type="button"
                    className="h-full w-full cursor-pointer rounded-lg bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    aria-label={t("workflows.creation.resources.selectNode", {
                      name: node.data.name,
                    })}
                    aria-pressed={selectedNodeId === node.id}
                    onClick={() => onNodeSelect(node.id)}
                  />
                </foreignObject>
              ) : null}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
