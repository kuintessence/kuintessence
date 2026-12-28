import type {
  SpackCatalogPackage,
  UsecasePackage,
  UsecasePackageSpec,
} from "../../lib/software-client";
import { optionalText } from "./software-fields";
import { catalogPackageKey } from "./spack-catalog";

export interface SpackSpecConfig {
  compiler: string;
  moduleName: string;
  variants: string;
  version: string;
}

export const emptySpackSpec: SpackSpecConfig = {
  compiler: "",
  moduleName: "",
  variants: "",
  version: "",
};

export function makeSpackSpecPreview(
  packageName: string,
  version: string,
  compiler: string,
  variants: string,
  defaultSpec?: string,
): string {
  if (defaultSpec && !version.trim() && !compiler.trim() && !variants.trim()) return defaultSpec;
  const head = `${packageName}${version.trim() ? `@${version.trim()}` : ""}${
    compiler.trim() ? `%${compiler.trim()}` : ""
  }`;
  const tail = variants.trim();
  return tail ? `${head} ${tail}` : head;
}

export function makeSpackSoftwareSpec(
  pkg: SpackCatalogPackage,
  config: SpackSpecConfig,
): UsecasePackageSpec["software"] {
  const version = optionalText(config.version);
  const compiler = optionalText(config.compiler);
  const useDefault = !!pkg.defaultSpec && !version && !compiler && !config.variants.trim();
  return {
    kind: "Spack",
    name:
      useDefault && pkg.defaultSpec
        ? pkg.defaultSpec
        : makeSpackSpecPreview(pkg.metadata?.name ?? pkg.name, version ?? "", compiler ?? "", ""),
    ...(version ? { version } : {}),
    ...(compiler ? { compiler } : {}),
    ...(optionalText(config.moduleName) ? { moduleName: optionalText(config.moduleName) } : {}),
    variantRef: catalogPackageKey(pkg),
    argumentList: config.variants.split(/\s+/).filter((token) => token.length > 0),
  };
}

export function makeUsecaseSpec(
  commandFile: string,
  inputDescriptor: string,
  argumentFormat: string,
  software: SpackCatalogPackage,
  specConfig: SpackSpecConfig,
): UsecasePackageSpec {
  return {
    ...makeSingleArgument(commandFile, inputDescriptor, argumentFormat),
    software: makeSpackSoftwareSpec(software, specConfig),
    environments: [],
    filesomeInputs: [],
    filesomeOutputs: [],
    valueOutputs: [],
  };
}

export function makeSingleArgument(
  commandFile: string,
  inputDescriptor: string,
  argumentFormat: string,
): Pick<UsecasePackageSpec, "arguments" | "usecase"> {
  const descriptor = inputDescriptor.trim();
  const hasInput = descriptor.length > 0;
  return {
    usecase: {
      commandFile,
      inputSlots: hasInput
        ? [
            {
              kind: "Text",
              descriptor,
              refMaterials: [{ kind: "ArgRef", descriptor, sort: 0 }],
            },
          ]
        : [],
    },
    arguments: hasInput ? [{ descriptor, valueFormat: argumentFormat.trim() || "{}" }] : [],
  };
}

// Only edit a binding here if the compact editor can reproduce every reference.
export function canEditSingleArgument(spec: UsecasePackageSpec): boolean {
  if (spec.inputs || spec.usecase.inputSlots.length > 1 || spec.arguments.length > 1) return false;
  const [slot] = spec.usecase.inputSlots;
  const [argument] = spec.arguments;
  if (!slot || !argument) return !slot && !argument;
  const [reference] = slot.refMaterials;
  return (
    slot.kind === "Text" &&
    slot.descriptor === argument.descriptor &&
    slot.refMaterials.length === 1 &&
    reference?.kind === "ArgRef" &&
    reference.descriptor === argument.descriptor &&
    reference.sort === 0
  );
}

export function softwareSummary(pkg: UsecasePackage): string {
  const software = pkg.spec.software;
  if (software.kind === "Singularity") return `${software.image}:${software.tag}`;
  if (software.kind === "Bare") return "Bare";

  // A compiler suffix may contain its own version, for example %gcc@13.
  const name = software.name.trim();
  const packagePart = name.split(/[%+~\s]/, 1)[0] ?? "";
  const displayName =
    software.version && !packagePart.includes("@")
      ? `${packagePart}@${software.version}${name.slice(packagePart.length)}`
      : name;
  return [displayName, ...software.argumentList].filter(Boolean).join(" ");
}
