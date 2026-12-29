import type {
  QueueRegistryView,
  QueueSubmitEligibility,
  QueueTargetMode,
} from "@kuintessence/shared/browser";
import { QueueRegistryViewSchema } from "@kuintessence/shared/browser";

export type PlacementSelection = { mode: "auto" } | { mode: "default" | "named"; queueId: string };

export function queueTargetMode(
  queue: Pick<QueueRegistryView, "target" | "queueName">,
): QueueTargetMode | null {
  if (queue.target) return queue.target.mode;
  return queue.queueName ? "named" : null;
}

export function queueEligibility(
  queue: Pick<QueueRegistryView, "submitEligibility">,
): QueueSubmitEligibility {
  return queue.submitEligibility ?? { state: "ready", reason: null, retryable: false };
}

export function buildSchedulingStrategy(
  selection: PlacementSelection,
): { queueId: string } | undefined {
  return selection.mode === "auto" || !selection.queueId
    ? undefined
    : { queueId: selection.queueId };
}

export function isPlacementSelectionAvailable(
  selection: PlacementSelection,
  queues: readonly QueueRegistryView[],
): boolean {
  if (selection.mode === "auto") return true;
  if (!selection.queueId) return false;
  const queue = queues.find((item) => item.queueId === selection.queueId);
  return Boolean(queue && queueTargetMode(queue) === selection.mode);
}

export function queueDisplayName(queue: {
  name: string;
  clusterName?: string | null;
  federation?: { partnerName: string | null };
}): string {
  if (queue.federation) {
    return queue.federation.partnerName
      ? `${queue.name} ${queue.federation.partnerName}`
      : queue.name;
  }
  const cluster = queue.clusterName?.trim();
  return cluster && !queue.name.split(" · ").includes(cluster)
    ? `${queue.name} · ${cluster}`
    : queue.name;
}

export function queueTargetLabel(
  queue: Parameters<typeof queueDisplayName>[0] & {
    queueName?: string | null;
    resolvedQueueName?: string | null;
  },
): string {
  const label = queueDisplayName(queue);
  const target = queue.queueName ?? queue.resolvedQueueName;
  return target && !queue.federation && !label.split(" · ").includes(target)
    ? `${label} · ${target}`
    : label;
}

export function parseVisibleQueues(value: unknown): QueueRegistryView[] {
  if (typeof value !== "object" || value === null || !("queues" in value)) {
    throw new Error("Queue list response is invalid");
  }
  return QueueRegistryViewSchema.array().parse(value.queues);
}
