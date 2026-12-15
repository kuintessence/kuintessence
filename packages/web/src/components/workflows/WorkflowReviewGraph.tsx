import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "../../lib/use-media-query";
import { yamlToGraph } from "../../lib/yaml-graph-sync";
import { useFluentAppearance } from "../ThemeProvider";

const NODE_WIDTH = 198;
const NODE_HEIGHT = 69;
const PADDING = 24;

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

  const nodes = parsed.graph.nodes;
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const width = Math.max(...nodes.map((node) => node.position.x + NODE_WIDTH)) + PADDING * 2;
  const height = Math.max(...nodes.map((node) => node.position.y + NODE_HEIGHT)) + PADDING * 2;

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
                minWidth: width > 520 ? width : undefined,
                aspectRatio: `${width} / ${Math.max(height, 176)}`,
              }
            : undefined
        }
        height="100%"
        preserveAspectRatio="xMidYMid meet"
        role="img"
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
        {parsed.graph.edges.map((edge) => {
          const source = nodeById.get(edge.source);
          const target = nodeById.get(edge.target);
          if (!source || !target) return null;
          const x1 = source.position.x + PADDING + (vertical ? NODE_WIDTH / 2 : NODE_WIDTH);
          const y1 = source.position.y + PADDING + (vertical ? NODE_HEIGHT : NODE_HEIGHT / 2);
          const x2 = target.position.x + PADDING + (vertical ? NODE_WIDTH / 2 : 0);
          const y2 = target.position.y + PADDING + (vertical ? 0 : NODE_HEIGHT / 2);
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
              strokeWidth="1.5"
            />
          );
        })}
        {nodes.map((node) => {
          const x = node.position.x + PADDING;
          const y = node.position.y + PADDING;
          return (
            <g key={node.id} data-testid={`workflow-review-node-${node.id}`}>
              <rect
                x={x}
                y={y}
                width={NODE_WIDTH}
                height={NODE_HEIGHT}
                rx="8"
                className={
                  selectedNodeId === node.id
                    ? "fill-brand-soft stroke-brand"
                    : "fill-card stroke-border"
                }
                strokeWidth={selectedNodeId === node.id ? "2" : "1.5"}
              />
              <foreignObject x={x + 12} y={y + 7} width={NODE_WIDTH - 24} height={20}>
                <div
                  title={node.data.name}
                  className="truncate text-xs font-semibold text-foreground"
                >
                  {node.data.name}
                </div>
              </foreignObject>
              <text x={x + 12} y={y + 43} className="fill-muted-foreground text-[10px]">
                {t(`workflow.editor.nodeTypes.${node.data.kind}`, {
                  defaultValue: node.data.kind,
                })}
              </text>
              <text x={x + 12} y={y + 59} className="fill-muted-foreground font-mono text-[9px]">
                {node.id.slice(0, 28)}
              </text>
              {onNodeSelect ? (
                <foreignObject x={x} y={y} width={NODE_WIDTH} height={NODE_HEIGHT}>
                  <button
                    type="button"
                    className="h-full w-full cursor-pointer rounded-lg bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    aria-label={t("workflows.creation.resources.selectNode", {
                      name: node.data.name,
                    })}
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
