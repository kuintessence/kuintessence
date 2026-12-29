import { compileFlow } from "helpful-flow/dsl";
import entries from "./catalog.json";
import G01 from "./flows/G01.flow.json";
import G02 from "./flows/G02.flow.json";
import G04 from "./flows/G04.flow.json";
import G08 from "./flows/G08.flow.json";
import G09 from "./flows/G09.flow.json";
import G14 from "./flows/G14.flow.json";
import G17 from "./flows/G17.flow.json";
import G18 from "./flows/G18.flow.json";
import G21 from "./flows/G21.flow.json";
import G22 from "./flows/G22.flow.json";
import G23 from "./flows/G23.flow.json";
import G26 from "./flows/G26.flow.json";
import G27 from "./flows/G27.flow.json";
import G28 from "./flows/G28.flow.json";
import G30 from "./flows/G30.flow.json";
import T02 from "./flows/T02.flow.json";
import T04 from "./flows/T04.flow.json";
import T06 from "./flows/T06.flow.json";
import type { FunctionMap, MapEdge, MapNode } from "./model";

type StepDetails = Omit<MapNode, "id" | "kind" | "name" | "purpose" | "summary" | "route"> & {
  labelEn: string;
  descriptionEn: string;
  purpose?: MapNode["purpose"];
};

interface ProcessEntry extends Omit<FunctionMap, "title" | "nodes" | "edges"> {
  type: "process";
  titleEn: string;
  details: Record<string, StepDetails>;
  conditions: Record<string, { en: string; kind: MapEdge["kind"] }>;
}

const definitions: Record<string, unknown> = {
  G01,
  G02,
  G04,
  G08,
  G09,
  G14,
  G17,
  G18,
  G21,
  G22,
  G23,
  G26,
  G27,
  G28,
  G30,
  T02,
  T04,
  T06,
};

function processMap(entry: ProcessEntry): FunctionMap {
  const { details, conditions, titleEn, ...metadata } = entry;
  const { title, nodes, edges, ...flowOptions } = compileFlow(definitions[entry.id]);
  return {
    ...metadata,
    title: { zh: title, en: titleEn },
    flowOptions,
    nodes: nodes.map((step) => {
      const detail = details[step.id];
      if (!detail?.descriptionEn || !step.href || !step.description) {
        throw new Error(`Missing step details or destination for ${step.id}`);
      }
      const { labelEn, descriptionEn, purpose, ...fields } = detail;
      const summary = { zh: step.description, en: descriptionEn };
      return {
        ...fields,
        id: step.id,
        kind: "action",
        route: step.href,
        name: { zh: step.label, en: labelEn },
        summary,
        purpose: purpose ?? summary,
      };
    }),
    edges: edges.map(({ source, target, label, dashed }) => {
      const condition = label && conditions[label];
      if (!condition) throw new Error(`Missing condition for ${source} → ${target}`);
      return {
        source,
        target,
        dashed,
        basis: "design",
        kind: condition.kind,
        label: { zh: label, en: condition.en },
      };
    }),
  };
}

export const FUNCTION_MAPS = (entries as (FunctionMap | ProcessEntry)[]).map((entry) =>
  "details" in entry ? processMap(entry) : entry,
);
