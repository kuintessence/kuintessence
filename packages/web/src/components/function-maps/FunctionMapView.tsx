import dagre from "@dagrejs/dagre";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { type CSSProperties, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "../../lib/use-media-query";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { RefreshButton } from "../ui/refresh-button";
import { WORKSPACE_DOMAINS, WORKSPACE_IDENTITIES } from "../workspace-navigation";
import { mapNavigationPath } from "./access";
import { FunctionMapIcon } from "./icons";
import {
  type FunctionMap,
  type MapNode,
  type MapObservation,
  type MapRuntime,
  mapText,
} from "./model";
import { ProcessFlow } from "./ProcessFlow";
import { useMapPreferences } from "./preferences";
import "./function-maps.css";

const detailGrid =
  "grid items-baseline gap-x-4 gap-y-1 sm:gap-y-3 max-sm:[&>dd+dt]:mt-2 break-words text-sm leading-6 sm:grid-cols-[7rem_minmax(0,1fr)] [&>dt]:text-muted-foreground";
const WIDTH = 208;
const EDGE_LABEL = { width: 106, height: 64, labelpos: "c" } as const;
const MARGIN = 12;

function layout(model: FunctionMap, height: number, compact: boolean, vertical: boolean) {
  const graph = new dagre.graphlib.Graph({ multigraph: true });
  const hasLabels = model.edges.some((edge) => edge.kind !== "contains");
  // Keep node text at reading size. On a tablet prefer a vertical sequence to a wide row.
  const nodeWidth = hasLabels && compact ? (vertical ? 138 : 152) : WIDTH;
  graph.setGraph({
    rankdir: hasLabels && vertical ? "TB" : "LR",
    ranksep: hasLabels ? 24 : 56,
    nodesep: vertical && hasLabels ? 16 : 24,
    marginx: MARGIN,
    marginy: MARGIN,
  });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const node of model.nodes) graph.setNode(node.id, { width: nodeWidth, height });
  model.edges.forEach((edge, index) => {
    // Dagre positions labels and nodes together. Each edge needs its own mutable bounds.
    const label = edge.kind === "contains" ? {} : { ...EDGE_LABEL };
    graph.setEdge(edge.source, edge.target, label, String(index));
  });
  dagre.layout(graph);
  if (!model.edges.length && model.nodes.length) {
    const columns = Math.min(6, model.nodes.length, Math.ceil(Math.sqrt(model.nodes.length * 1.2)));
    model.nodes.forEach((node, index) => {
      Object.assign(graph.node(node.id), {
        x: 12 + WIDTH / 2 + (index % columns) * (WIDTH + 24),
        y: 12 + height / 2 + Math.floor(index / columns) * (height + 24),
      });
    });
    graph.graph().width = columns * (WIDTH + 24);
    graph.graph().height = Math.ceil(model.nodes.length / columns) * (height + 24);
  }
  if (
    model.nodes.length > 4 &&
    model.edges.length === model.nodes.length - 1 &&
    model.edges.every((edge) => edge.kind === "contains" && edge.source === model.nodes[0]?.id)
  ) {
    const columns = 3;
    const scope = model.nodes[0];
    if (scope) {
      const root = graph.node(scope.id);
      root.x = 24 + WIDTH / 2 + WIDTH + 40;
      root.y = 24 + height / 2;
      model.nodes.slice(1).forEach((node, index) => {
        const position = graph.node(node.id);
        position.x = 24 + WIDTH / 2 + (index % columns) * (WIDTH + 40);
        position.y = 24 + height / 2 + 136 + Math.floor(index / columns) * (height + 48);
        const edge = graph.edge({ v: scope.id, w: node.id, name: String(index) });
        const busY = root.y + height / 2 + 28;
        const railX = position.x - WIDTH / 2 - 16;
        edge.points =
          Math.floor(index / columns) === 0
            ? [
                { x: root.x, y: root.y + height / 2 },
                { x: root.x, y: busY },
                { x: position.x, y: busY },
                { x: position.x, y: position.y - height / 2 },
              ]
            : [
                { x: root.x, y: root.y + height / 2 },
                { x: root.x, y: busY },
                { x: railX, y: busY },
                { x: railX, y: position.y - height / 2 - 24 },
                { x: position.x, y: position.y - height / 2 - 24 },
                { x: position.x, y: position.y - height / 2 },
              ];
      });
      graph.graph().width = columns * (WIDTH + 40) + 8;
      graph.graph().height =
        48 + height + 136 + Math.floor((model.nodes.length - 2) / columns) * (height + 48);
    }
  }
  // Dagre can route long edges outside the bounds of the nodes and labels.
  let left = 0;
  let top = 0;
  let right = graph.graph().width ?? 0;
  let bottom = graph.graph().height ?? 0;
  for (const edge of graph.edges()) {
    for (const point of graph.edge(edge).points) {
      left = Math.min(left, point.x - MARGIN);
      top = Math.min(top, point.y - MARGIN);
      right = Math.max(right, point.x + MARGIN);
      bottom = Math.max(bottom, point.y + MARGIN);
    }
  }
  return { graph, left, top, width: right - left, height: bottom - top };
}
export function FunctionMapView({
  model,
  language,
  runtime,
  onOpen,
  embedded = false,
  inDialog = false,
  initialNodeId,
}: {
  model: FunctionMap;
  language: string;
  runtime?: MapRuntime;
  onOpen?: (node: MapNode) => void;
  embedded?: boolean;
  inDialog?: boolean;
  initialNodeId?: string;
}) {
  const { t } = useTranslation();
  const marker = useId().replace(/:/g, "");
  const { prefs } = useMapPreferences();
  const { flow, color, lineWidth, duration } = prefs.appearance;
  const trigger = useRef<HTMLButtonElement | null>(null);
  const canvas = useRef<HTMLElement>(null);
  const openingDestination = useRef(false);
  const [flowKey, setFlowKey] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const mobile = useMediaQuery("(max-width: 767px)");
  useEffect(() => {
    if (!initialNodeId) return;
    // Let the parent dialog enter the portal before opening its nested detail.
    const frame = requestAnimationFrame(() => setSelected(initialNodeId));
    return () => cancelAnimationFrame(frame);
  }, [initialNodeId]);
  const height = model.type === "runtime" ? 112 : 96;
  const tablet = useMediaQuery("(max-width: 1151px)");
  const compact = inDialog && model.type === "dependency" && language.startsWith("zh");
  const diagram = useMemo(
    () => (model.type === "process" ? null : layout(model, height, compact, inDialog && tablet)),
    [model, height, compact, inDialog, tablet],
  );
  const node = model.nodes.find((item) => item.id === selected);
  const observations = new Map(runtime?.observations.map((item) => [item.nodeId, item]));
  const text = (value: Parameters<typeof mapText>[0]) => mapText(value, language);
  function entrance(item: MapNode) {
    const [path = "", hash = ""] = item.route.split("#");
    const [tab, subsection] = hash.split("/");
    const routes = WORKSPACE_IDENTITIES.flatMap((identity) =>
      identity.sections.flatMap((section) => section.items.map((entry) => ({ identity, entry }))),
    );
    const match =
      routes.find(({ entry }) => entry.to === path && (entry.hash ?? "") === hash) ??
      routes.find(({ entry }) => entry.to === path && entry.hash === tab) ??
      routes.find(({ entry }) => entry.to === mapNavigationPath(path));
    const domain = WORKSPACE_DOMAINS.find((domain) => domain.id === match?.identity.domain);
    const section = "labelKey" in item.section ? t(item.section.labelKey) : text(item.section);
    return [
      domain ? t(domain.labelKey) : null,
      match ? t(match.entry.labelKey) : text(model.title),
      path === "/settings" && subsection && match?.entry.hash === tab
        ? t(`settings.sections.${subsection}`)
        : null,
      section,
    ]
      .filter((part, index, parts) => part && part !== parts[index - 1])
      .join(" / ");
  }
  return (
    <section className="function-map" data-map-id={model.id} data-map-type={model.type}>
      {!embedded ? <h2 className="mb-2 text-sm font-semibold">{text(model.title)}</h2> : null}
      {runtime && (text(runtime.notice) || runtime.refresh) ? (
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          {text(runtime.notice) ? <p role="status">{text(runtime.notice)}</p> : null}
          {runtime.refresh ? (
            <RefreshButton
              variant="ghost"
              disabled={runtime.refreshing}
              onClick={runtime.refresh}
              label={t("common.refresh")}
            >
              <RefreshCw aria-hidden="true" />
            </RefreshButton>
          ) : null}
        </div>
      ) : null}
      {model.nodes.length === 0 ? (
        <p role="status">{t("functionMaps.noData")}</p>
      ) : (
        <section
          ref={canvas}
          className="function-map-canvas"
          data-flow={flow}
          style={
            {
              "--map-line-color": `var(--${color})`,
              "--map-line-width": lineWidth,
              "--map-flow-duration": `${duration}s`,
            } as CSSProperties
          }
          aria-label={t("functionMaps.canvas")}
          onFocusCapture={(event) => {
            // Helpful Flow moves keyboard focus within its viewport. The dialog scrolls separately.
            if (inDialog && event.target.matches('[data-helpful-flow="node"]')) {
              event.target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
            }
          }}
          onClickCapture={(event) => {
            if (event.target instanceof Element) trigger.current = event.target.closest("button");
          }}
        >
          {diagram && mobile ? (
            <ul className="space-y-2">
              {model.nodes.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="flex w-full items-start gap-3 rounded-md border p-3 text-left text-sm"
                    aria-haspopup="dialog"
                    aria-expanded={selected === item.id}
                    data-map-node={item.id}
                    onClick={() => setSelected(item.id)}
                  >
                    <FunctionMapIcon name={item.icon} />
                    <span className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                      <span className="block font-semibold">{text(item.name)}</span>
                      {observations.has(item.id) ? (
                        <ObservationSummary observation={observations.get(item.id)} />
                      ) : item.summary ? (
                        <span className="block text-muted-foreground">{text(item.summary)}</span>
                      ) : null}
                      {model.edges
                        .filter((edge) => edge.source === item.id)
                        .map((edge) => {
                          const target = model.nodes.find((node) => node.id === edge.target);
                          return (
                            target && (
                              <span
                                key={edge.target + edge.kind + edge.label.zh}
                                className="block text-xs"
                              >
                                {text(edge.label)} → {text(target.name)}
                              </span>
                            )
                          );
                        })}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : diagram ? (
            <svg
              width={diagram.width}
              height={diagram.height}
              style={{
                width: inDialog ? diagram.width : undefined,
                maxWidth: diagram.width,
                marginInline: "auto",
              }}
              viewBox={`${diagram.left} ${diagram.top} ${diagram.width} ${diagram.height}`}
              aria-label={text(model.title)}
            >
              <title>{text(model.title)}</title>
              <defs>
                <marker
                  id={marker}
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--map-line-color)" />
                </marker>
              </defs>
              {model.edges.map((edge, index) => {
                const route = diagram.graph.edge({
                  v: edge.source,
                  w: edge.target,
                  name: String(index),
                });
                const points = route.points;
                const fallback = points[Math.floor(points.length / 2)];
                const middle: { x: number; y: number } | undefined = fallback
                  ? { x: route.x ?? fallback.x, y: route.y ?? fallback.y }
                  : undefined;
                if (!middle) return null;
                return (
                  <g key={`${edge.source}:${edge.target}:${edge.kind}:${edge.label.zh}`}>
                    <path
                      d={points
                        .map(
                          (point: { x: number; y: number }, i: number) =>
                            `${i ? "L" : "M"}${point.x},${point.y}`,
                        )
                        .join(" ")}
                      className="function-map-connection"
                      fill="none"
                      strokeDasharray={
                        edge.kind === "contains" || edge.kind === "observes" ? "4 4" : undefined
                      }
                      markerEnd={`url(#${marker})`}
                    />
                    {flow ? (
                      <path
                        className="function-map-flow"
                        d={points
                          .map(
                            (point: { x: number; y: number }, i: number) =>
                              `${i ? "L" : "M"}${point.x},${point.y}`,
                          )
                          .join(" ")}
                        fill="none"
                      />
                    ) : null}
                    {edge.kind !== "contains" ? (
                      <foreignObject
                        x={middle.x - EDGE_LABEL.width / 2}
                        y={middle.y - EDGE_LABEL.height / 2}
                        width={EDGE_LABEL.width}
                        height={EDGE_LABEL.height}
                      >
                        <div className="flex h-full items-center justify-center">
                          <span
                            title={text(edge.label)}
                            className="function-map-edge text-center text-xs leading-tight"
                          >
                            {text(edge.label)}
                          </span>
                        </div>
                      </foreignObject>
                    ) : null}
                  </g>
                );
              })}
              {model.nodes.map((item) => {
                const position = diagram.graph.node(item.id);
                const x = position.x - position.width / 2;
                const y = position.y - height / 2;
                return (
                  <g key={item.id}>
                    <foreignObject x={x} y={y} width={position.width} height={height}>
                      <button
                        type="button"
                        className="function-map-node h-full w-full text-left"
                        aria-haspopup="dialog"
                        data-map-node={item.id}
                        aria-expanded={selected === item.id}
                        onFocus={(event) => {
                          // Keyboard focus on an SVG foreignObject can leave most of it offscreen.
                          if (inDialog && event.currentTarget.matches(":focus-visible")) {
                            event.currentTarget.scrollIntoView({
                              block: "nearest",
                              inline: "nearest",
                            });
                          }
                        }}
                        onClick={() => setSelected(item.id)}
                      >
                        <FunctionMapIcon name={item.icon} />
                        <span className="function-map-node-content">
                          {observations.has(item.id) ? (
                            <>
                              <span className="line-clamp-2 text-balance text-sm font-semibold leading-tight">
                                {text(item.name)}
                              </span>
                              <ObservationSummary observation={observations.get(item.id)} />
                            </>
                          ) : (
                            <>
                              <span className="line-clamp-2 text-balance text-sm font-semibold leading-tight">
                                {text(item.name)}
                              </span>
                              {item.summary ? (
                                <span className="mt-1 line-clamp-2 text-xs leading-tight text-muted-foreground">
                                  {text(item.summary)}
                                </span>
                              ) : null}
                            </>
                          )}
                        </span>
                      </button>
                    </foreignObject>
                  </g>
                );
              })}
            </svg>
          ) : (
            <ProcessFlow
              key={flowKey}
              inDialog={inDialog}
              model={model}
              language={language}
              appearance={prefs.appearance}
              onSelect={setSelected}
            />
          )}
        </section>
      )}
      <Dialog
        open={!!node}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        {node ? (
          <DialogContent
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!openingDestination.current) {
                // A deep link opens the detail without a click on its node.
                const source = trigger.current?.isConnected
                  ? trigger.current
                  : canvas.current
                      ?.querySelector(`[data-map-node="${CSS.escape(node.id)}"]`)
                      ?.closest("button");
                source?.focus();
              }
              openingDestination.current = false;
            }}
          >
            <DialogHeader>
              <DialogTitle>{text(node.name)}</DialogTitle>
              <DialogDescription>{text(model.title)}</DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-4">
              <dl className={detailGrid}>
                <dt>{t("functionMaps.mainFunction")}</dt>
                <dd className="leading-6">
                  {node.id.endsWith(".scope")
                    ? t("functionMaps.scopeFunction", {
                        names: model.nodes
                          .filter((item) => item.id !== node.id)
                          .map((item) => text(item.name))
                          .join(language.startsWith("zh") ? "、" : ", "),
                      })
                    : text(node.purpose)}
                </dd>
                <dt>{t("functionMaps.entrance")}</dt>
                <dd className="leading-6">{entrance(node)}</dd>
                {node.prerequisites ? (
                  <>
                    <dt>{t("functionMaps.preconditions")}</dt>
                    <dd>{text(node.prerequisites)}</dd>
                  </>
                ) : null}
                {node.input ? (
                  <>
                    <dt>{t("functionMaps.input")}</dt>
                    <dd>{text(node.input)}</dd>
                  </>
                ) : null}
                {node.output ? (
                  <>
                    <dt>{t("functionMaps.output")}</dt>
                    <dd>{text(node.output)}</dd>
                  </>
                ) : null}
              </dl>
              {observations.get(node.id) ? (
                <ObservationDetails observation={observations.get(node.id)} language={language} />
              ) : null}
            </DialogBody>
            {onOpen ? (
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    openingDestination.current = true;
                    setSelected(null);
                    // A same-page action can leave the full workflow open above its target.
                    if (trigger.current?.closest('[data-helpful-flow="panel"]')) {
                      setFlowKey((key) => key + 1);
                    }
                    onOpen(node);
                  }}
                >
                  <ArrowUpRight aria-hidden="true" />
                  {t("functionMaps.open")}
                </Button>
              </DialogFooter>
            ) : null}
          </DialogContent>
        ) : null}
      </Dialog>
    </section>
  );
}

function ObservationSummary({ observation }: { observation?: MapObservation }) {
  const { t } = useTranslation();
  return (
    <span data-runtime-summary className="mt-1 block space-y-1 text-xs leading-4">
      <span className="block text-muted-foreground">
        {t(`functionMaps.acquisition.${observation?.acquisition ?? "unknown"}`)}
      </span>
      <span
        className={
          observation?.health === "confirmed-fault"
            ? "block font-medium text-status-failed"
            : "block font-medium"
        }
      >
        {t(`functionMaps.healthShort.${observation?.health ?? "unknown"}`)}
      </span>
    </span>
  );
}
function ObservationDetails({
  observation,
  language,
}: {
  observation?: MapObservation;
  language: string;
}) {
  const { t } = useTranslation();
  if (!observation) return null;
  const time = (value: string | null) =>
    value && Number.isFinite(Date.parse(value))
      ? new Date(value).toLocaleString(language)
      : t("functionMaps.notProvided");
  return (
    <dl className={detailGrid}>
      <dt>{t("functionMaps.acquisitionLabel")}</dt>
      <dd>{t(`functionMaps.acquisition.${observation.acquisition}`)}</dd>
      <dt>{t("functionMaps.lifecycle")}</dt>
      <dd>{observation.lifecycle ?? t("functionMaps.notProvided")}</dd>
      <dt>{t("functionMaps.progress")}</dt>
      <dd>{observation.progress ?? t("functionMaps.notProvided")}</dd>
      <dt>{t("functionMaps.health")}</dt>
      <dd>{t(`functionMaps.healthStates.${observation.health ?? "unknown"}`)}</dd>
      <dt>{t("functionMaps.observedAt")}</dt>
      <dd>{time(observation.observedAt)}</dd>
      <dt>{t("functionMaps.fetchedAt")}</dt>
      <dd>{time(observation.fetchedAt)}</dd>
      <dt>{t("functionMaps.source")}</dt>
      <dd className="break-all">{observation.source}</dd>
      <dt>{t("functionMaps.facts")}</dt>
      <dd>{mapText(observation.facts, language)}</dd>
    </dl>
  );
}
