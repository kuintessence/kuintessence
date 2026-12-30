import {
  type JobDataInputs,
  type JobUsecaseInputs,
  JobUsecaseInputValueSchema,
} from "@kuintessence/shared/browser";
import { sensitiveJobInput } from "../../lib/job-submit-draft";
import type { TypedUsecaseInput, UsecasePackage } from "../../lib/software-client";

export type UsecaseInputs = JobUsecaseInputs;

export function initialUsecaseInputs(
  pkg: UsecasePackage,
  source?: Record<string, unknown> | null,
): UsecaseInputs {
  const inputs: UsecaseInputs = {};
  for (const slot of visibleInputSlots(pkg)) {
    const key = slot.descriptor;
    const contract = pkg.spec.inputs?.find((input) => input.descriptor === key);
    if (source !== undefined) {
      const previous = source?.[key];
      if (sensitiveJobInput(key, previous)) continue;
      const parsed = JobUsecaseInputValueSchema.safeParse(previous);
      if (!parsed.success) continue;
      if (
        slot.kind === "Text" &&
        typeof parsed.data === "string" &&
        validTextInput(parsed.data, contract)
      ) {
        inputs[key] = parsed.data;
      } else if (
        slot.kind === "File" &&
        typeof parsed.data !== "string" &&
        isBatchFileSlot(pkg, key) === Array.isArray(parsed.data)
      ) {
        inputs[key] = parsed.data;
      }
    } else if (
      slot.kind === "Text" &&
      ["string", "number", "boolean"].includes(typeof contract?.default)
    ) {
      inputs[key] = String(contract?.default);
    }
  }
  return inputs;
}

export function changedUsecaseFields(previous: UsecasePackage, next: UsecasePackage): string[] {
  function fields(pkg: UsecasePackage) {
    const result = new Map<string, string>();
    for (const slot of visibleInputSlots(pkg)) {
      result.set(slot.descriptor, isBatchFileSlot(pkg, slot.descriptor) ? "FileBatch" : slot.kind);
    }
    for (const input of pkg.spec.inputs ?? []) {
      result.set(input.descriptor, JSON.stringify(input));
    }
    return result;
  }
  const before = fields(previous);
  const after = fields(next);
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (key) => before.get(key) !== after.get(key),
  );
}

export function isBatchFileSlot(pkg: UsecasePackage, descriptor: string): boolean {
  const slot = pkg.spec.usecase.inputSlots.find((item) => item.descriptor === descriptor);
  const fileRef = slot?.refMaterials.find((ref) => ref.kind === "FileInputRef");
  if (fileRef?.kind !== "FileInputRef")
    return (
      pkg.spec.inputs?.some(
        (input) => input.descriptor === descriptor && input.type === "FileBatch",
      ) ?? false
    );
  const material = pkg.spec.filesomeInputs.find((item) => item.descriptor === fileRef.descriptor);
  return material?.fileKind.kind === "Batched";
}

export function isStdinTextSlot(pkg: UsecasePackage, descriptor: string): boolean {
  const slot = pkg.spec.usecase.inputSlots.find((item) => item.descriptor === descriptor);
  return slot?.refMaterials.some((ref) => ref.kind === "StdinRef") ?? false;
}

export function isScriptDescriptor(name: string) {
  return ["script", "shell", "shell_script", "command", "cmd"].includes(name.trim().toLowerCase());
}

function isInternalScriptSlot(slot: UsecasePackage["spec"]["usecase"]["inputSlots"][number]) {
  return (
    slot.kind === "Text" &&
    isScriptDescriptor(slot.descriptor) &&
    slot.refMaterials.some((ref) => ref.kind === "ArgRef" || ref.kind === "StdinRef")
  );
}

export function visibleInputSlots(pkg: UsecasePackage) {
  const slots = pkg.spec.usecase.inputSlots.filter((slot) => !isInternalScriptSlot(slot));
  return [
    ...slots,
    ...(pkg.spec.inputs ?? [])
      .filter(
        (input) =>
          input.type !== "Dataset" &&
          !pkg.spec.usecase.inputSlots.some((slot) => slot.descriptor === input.descriptor),
      )
      .map((input) => ({
        descriptor: input.descriptor,
        kind:
          input.type === "File" || input.type === "FileBatch"
            ? ("File" as const)
            : ("Text" as const),
        refMaterials: [],
      })),
  ];
}

export function isDomainUsecase(pkg: UsecasePackage): boolean {
  return !pkg.spec.usecase.inputSlots.some(isInternalScriptSlot);
}

export function usecaseFieldId(descriptor: string): string {
  return `submit-usecase-input-${descriptor.replaceAll(/[^a-zA-Z0-9_-]/g, "-")}`;
}

export function datasetInputs(pkg: UsecasePackage | null) {
  if (pkg?.spec.softwareRef === undefined) return [];
  return pkg.spec.inputs.filter((input) => input.type === "Dataset");
}

export function usecaseInputCount(pkg: UsecasePackage): number {
  return visibleInputSlots(pkg).length + datasetInputs(pkg).length;
}

export function hasUnboundInputs(pkg: UsecasePackage): boolean {
  return visibleInputSlots(pkg).some((slot) => slot.refMaterials.length === 0);
}

export function validTextInput(value: string, contract?: TypedUsecaseInput): boolean {
  if (!value.trim()) return contract?.required === false;
  if (!contract) return true;
  if (contract.type === "Boolean" && !["true", "false"].includes(value)) return false;
  if (contract.enum && !contract.enum.includes(value)) return false;
  if (contract.pattern) {
    try {
      if (!new RegExp(contract.pattern).test(value)) return false;
    } catch {
      return false;
    }
  }
  if (contract.type === "Integer" || contract.type === "Number") {
    const number = Number(value);
    if (!Number.isFinite(number) || (contract.type === "Integer" && !Number.isInteger(number)))
      return false;
    if (contract.minimum !== undefined && number < contract.minimum) return false;
    if (contract.maximum !== undefined && number > contract.maximum) return false;
  }
  return true;
}

export function firstInvalidUsecaseInput(
  pkg: UsecasePackage,
  inputs: UsecaseInputs,
  dataInputs: JobDataInputs,
  dataInputValidity: Record<string, boolean>,
): string | undefined {
  for (const slot of visibleInputSlots(pkg)) {
    const value = inputs[slot.descriptor];
    const contract = pkg.spec.inputs?.find((input) => input.descriptor === slot.descriptor);
    if (slot.kind === "Text") {
      if (!validTextInput(typeof value === "string" ? value : "", contract)) return slot.descriptor;
    } else if (isBatchFileSlot(pkg, slot.descriptor)) {
      if (!Array.isArray(value) || !value.length) return slot.descriptor;
    } else if (!value || typeof value !== "object" || Array.isArray(value)) {
      return slot.descriptor;
    }
  }
  return datasetInputs(pkg).find((input) => {
    const selected = dataInputs[input.descriptor] !== undefined;
    return selected ? dataInputValidity[input.descriptor] !== true : input.required;
  })?.descriptor;
}
