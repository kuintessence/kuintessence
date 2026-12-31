/**
 * Job-related types shared by the Jobs page, JobDetailSheet, and workflow run view.
 */

import type { JobDataInputs } from "@kuintessence/shared/browser";

export type JobView =
  | { view: "active" }
  | { view: "submissions" | "failures"; from: string; to: string; center?: string };

export interface JobRow {
  id: string;
  name: string;
  status: string;
  submittedAt: string;
  completedAt?: string | null;
  accessScope?: JobAccessScope;
}

export type JobReceipt = Pick<JobRow, "id" | "name" | "status">;

interface RequestedResources {
  cpus?: number;
  memoryMb?: number;
  gpus?: number;
  wallTimeSec?: number | null;
}

export interface JobDetail extends JobRow, RequestedResources {
  canCancel?: boolean;
  restrictedNoEgress?: boolean;
  cancellationSource?: "owner" | "delegate";
  submittedBy?: string | null;
  queueId?: string | null;
  schedulerQueueName?: string | null;
  schedulerLimits?: { nodeCount?: number } | null;
  federationRunId?: string | null;
  federationOutputs?: Record<
    string,
    Array<{ fileMetadataId: string; fileMetadataName: string }>
  > | null;
  command?: string | null;
  dispatchEpoch?: number;
  schedulerJobId?: string | null;
  agentId?: string | null;
  node?: string | null;
  reason?: string | null;
  workingDir?: string | null;
  startedAt?: string | null;
  exitCode?: number | null;
  errorMessage?: string | null;
  resources?: RequestedResources | null;
  appTemplateKey?: string | null;
  softwareRequirements?: Array<{ name: string; version?: string; installable?: boolean }> | null;
  usecasePackageId?: string | null;
  usecasePackageName?: string | null;
  usecasePackageVersion?: string | null;
  dataInputs?: JobDataInputs;
  usecaseInputs?: Record<string, unknown> | null;
  inputStaging?: Array<{ fileMetadataId: string; stagePath: string; sourceUrl?: string }> | null;
  expectedOutputs?: Array<{ descriptor: string; path: string; isBatch: boolean }> | null;
  fileOutputDescriptors?: string[] | null;
  collectedOutputs?: Record<string, string> | null;
  stdinText?: string | null;
}

export function isActiveJobStatus(status: string): boolean {
  return ["pending", "queued", "running"].includes(status.toLowerCase());
}

export function canCancelJob(job: JobDetail): boolean {
  // Local jobs can omit the permission flag. An explicit server denial always wins.
  return job.canCancel !== false && isActiveJobStatus(job.status);
}

export function canReuseJob(job: JobDetail): boolean {
  return (
    ["completed", "failed", "cancelled"].includes(job.status.toLowerCase()) &&
    !job.federationRunId &&
    (!job.accessScope || job.accessScope === "owner")
  );
}

// Stored jobs expose these columns directly. Submission payloads nest them under resources.
export function requestedResources(job: JobDetail): RequestedResources {
  return job.resources ?? job;
}

export const STATUS_FILTERS = [
  "ALL",
  "PENDING",
  "QUEUED",
  "RUNNING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
] as const;

export type StatusFilter = (typeof STATUS_FILTERS)[number];

export const ACCESS_SCOPE_FILTERS = [
  "all",
  "owner",
  "consumer_admin",
  "provider_operator",
  "platform",
] as const;

export type AccessScopeFilter = (typeof ACCESS_SCOPE_FILTERS)[number];
export type JobAccessScope = Exclude<AccessScopeFilter, "all"> | "authorization_service";
