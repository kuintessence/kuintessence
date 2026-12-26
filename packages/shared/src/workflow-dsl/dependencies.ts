import type { WorkflowNode, WorkflowSpec } from "./node";
import type { NodeInputSlot } from "./slot";

export function switchTargets(node: WorkflowNode): string[] {
  if (node.type !== "Switch") {
    return [];
  }
  const targets = node.cases.map((c) => c.to);
  return node.default === undefined ? targets : [...targets, node.default];
}

/** Bindings order producers before readers even without an explicit relation. */
export function inputSourceIds(node: WorkflowNode): string[] {
  const ids = new Set<string>();
  const addBinding = (ref: NodeInputSlot["from"]) => {
    if (ref && "node" in ref) ids.add(ref.node);
  };
  if ("inputSlots" in node) {
    for (const slot of node.inputSlots ?? []) {
      addBinding(slot.from);
      for (const source of slot.sources ?? []) ids.add(source.node);
    }
  }
  if (node.type === "SubWorkflow") {
    for (const input of node.inputs ?? []) addBinding(input.from);
  }
  if (node.type === "Loop") {
    for (const carry of node.carry ?? []) addBinding(carry.initial);
  }
  if (node.type === "Generate" && node.rule.kind === "FromFile" && node.rule.source !== "upload")
    addBinding(node.rule.source);
  if (node.type === "Reduce") ids.add(node.from.loop);
  return [...ids];
}

// A Switch chooses its target without a nodeRelation. Show the route on both
// canvases, but keep it out of editable edges and serialized data transfers.
export function switchEdges(
  nodes: readonly WorkflowNode[],
  relations: readonly { source: string; target: string }[],
) {
  const nodeIds = new Set(nodes.map((node) => node.id));
  const connected = new Set(relations.map((edge) => `${edge.source}->${edge.target}`));
  const branches: { id: string; source: string; target: string }[] = [];
  for (const node of nodes) {
    for (const target of new Set(switchTargets(node))) {
      const id = `${node.id}->${target}`;
      if (target !== node.id && nodeIds.has(target) && !connected.has(id)) {
        branches.push({ id: `branch:${id}`, source: node.id, target });
      }
    }
  }
  return branches;
}

// Node IDs are slugs and only unique within a spec. The slash cannot occur in
// a slug, so the path also works for nested workflows with repeated node IDs.
export function scopedNodeId(scope: string, id: string): string {
  return scope ? `${scope}/${id}` : id;
}

export interface WorkflowNodeEntry {
  node: WorkflowNode;
  key: string;
  name: string;
  scope: string;
  spec: WorkflowSpec;
  /** Only unambiguous nodes can read a legacy constraint keyed by local ID. */
  legacyIdAllowed: boolean;
}

/** Enumerate each static node once. All loop iterations share a placement. */
export function workflowNodeEntries(spec: WorkflowSpec): WorkflowNodeEntry[] {
  const entries: WorkflowNodeEntry[] = [];
  const idCounts = new Map<string, number>();
  function visit(current: WorkflowSpec, scope: string, parentName: string) {
    for (const node of current.nodeDrafts) {
      const key = scopedNodeId(scope, node.id);
      const label = node.name || node.id;
      const name = parentName ? `${parentName} / ${label}` : label;
      idCounts.set(node.id, (idCounts.get(node.id) ?? 0) + 1);
      entries.push({ node, key, name, scope, spec: current, legacyIdAllowed: false });
      if (node.type === "Loop") visit(node.body, key, name);
      if (node.type === "SubWorkflow" && node.ref.kind === "Inline")
        visit(node.ref.body, key, name);
    }
  }
  visit(spec, "", "");
  for (const entry of entries) entry.legacyIdAllowed = idCounts.get(entry.node.id) === 1;
  return entries;
}
