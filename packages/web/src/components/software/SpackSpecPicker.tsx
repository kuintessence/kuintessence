import { Edit3, Save } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  parseSpackCompilers,
  type SpackCatalogPackage,
  type SpackCompilerMetadata,
  type SpackPackageMetadata,
  type SpackVariantMetadata,
} from "../../lib/software-client";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { FormField } from "../ui/form-field";
import { Input, Textarea } from "../ui/input";
import {
  Sheet,
  SheetBody,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "../ui/sheet";
import { catalogPackageKey } from "./spack-catalog";
import { makeSpackSpecPreview, type SpackSpecConfig } from "./spack-spec";

interface SpackSpecPickerProps {
  selected: SpackCatalogPackage | null;
  config: SpackSpecConfig;
  onApply: (config: SpackSpecConfig) => void;
}

function previewSpec(selected: SpackCatalogPackage, config: SpackSpecConfig) {
  return makeSpackSpecPreview(
    selected.metadata?.name ?? selected.name,
    config.version,
    config.compiler,
    config.variants,
    selected.defaultSpec,
  );
}

function unlistedVersion(selected: SpackCatalogPackage, version: string) {
  const versions = selected.metadata?.versions;
  return Boolean(version.trim() && versions?.length && !versions.includes(version.trim()));
}

export function SpackSpecPickerField({ selected, config, onApply }: SpackSpecPickerProps) {
  const { t } = useTranslation();
  return (
    <Sheet key={selected ? catalogPackageKey(selected) : "none"}>
      <div
        className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
        data-testid="software-usecase-spec-field"
      >
        <div className="kq-form-field text-sm [overflow-wrap:anywhere]">
          <div className="kq-field-label">{t("software.manage.selectedSpackSpec")}</div>
          {selected ? (
            <>
              <div className="font-mono" data-testid="software-usecase-spack-spec-preview">
                {previewSpec(selected, config)}
              </div>
              {unlistedVersion(selected, config.version) && (
                <p className="text-sm text-status-failed">{t("software.manage.unlistedVersion")}</p>
              )}
              {config.moduleName && (
                <div className="text-xs text-muted-foreground">
                  {t("software.manage.module")} · {config.moduleName}
                </div>
              )}
            </>
          ) : (
            <div className="text-muted-foreground">{t("software.manage.noSpackSpec")}</div>
          )}
        </div>
        <SheetTrigger asChild>
          <Button
            type="button"
            variant="outline"
            disabled={!selected}
            data-testid="software-usecase-open-spec-picker"
          >
            <Edit3 />
            {t("software.manage.configureSpackSpec")}
          </Button>
        </SheetTrigger>
      </div>
      {selected && (
        <SheetContent width="max-w-2xl" data-testid="software-usecase-spec-picker">
          <SpackSpecEditor selected={selected} config={config} onApply={onApply} />
        </SheetContent>
      )}
    </Sheet>
  );
}

function SpackSpecEditor({
  selected,
  config,
  onApply,
}: SpackSpecPickerProps & { selected: SpackCatalogPackage }) {
  const { t } = useTranslation();
  const id = useId();
  const [draft, setDraft] = useState(config);
  const [confirmedVersion, setConfirmedVersion] = useState("");
  const needsConfirmation = unlistedVersion(selected, draft.version);
  function update(field: keyof SpackSpecConfig, value: string) {
    if (field === "version") setConfirmedVersion("");
    setDraft((current) => ({ ...current, [field]: value }));
  }
  return (
    <>
      <SheetHeader>
        <SheetTitle>{t("software.manage.specPickerTitle")}</SheetTitle>
        <SheetDescription>{t("software.manage.specPickerDescription")}</SheetDescription>
      </SheetHeader>
      <SheetBody className="grid min-w-0 content-start gap-5">
        <div className="kq-form-field text-sm">
          <div className="kq-field-label">{t("software.manage.spackSpec")}</div>
          <div className="break-all font-mono text-sm font-semibold">
            {previewSpec(selected, draft)}
          </div>
        </div>
        {selected.metadata ? (
          <SpackMetadataChoices
            metadata={selected.metadata}
            version={draft.version}
            onSoftwareVersionChange={(value) => update("version", value)}
            onVariantsChange={(value) => update("variants", value)}
            variants={draft.variants}
          />
        ) : null}
        {needsConfirmation && (
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={confirmedVersion === draft.version}
              onChange={(event) => setConfirmedVersion(event.target.checked ? draft.version : "")}
            />
            {t("software.manage.unlistedVersion")} {t("software.manage.confirmUnlisted")}
          </label>
        )}
        <CompilerParseBox onCompilerChange={(value) => update("compiler", value)} />
        <div className="kq-field-grid sm:grid-cols-2">
          <FormField id={`${id}-softwareVersion`} label={t("software.manage.softwareVersion")}>
            {(field) => (
              <Input
                {...field}
                value={draft.version}
                placeholder="2312"
                onChange={(e) => update("version", e.target.value)}
                data-testid="software-usecase-spec-version"
              />
            )}
          </FormField>
          <FormField id={`${id}-compiler`} label={t("software.manage.compiler")}>
            {(field) => (
              <Input
                {...field}
                value={draft.compiler}
                onChange={(e) => update("compiler", e.target.value)}
                data-testid="software-usecase-spec-compiler"
              />
            )}
          </FormField>
          <FormField id={`${id}-moduleName`} label={t("software.manage.module")}>
            {(field) => (
              <Input
                {...field}
                value={draft.moduleName}
                onChange={(e) => update("moduleName", e.target.value)}
                data-testid="software-usecase-spec-module"
              />
            )}
          </FormField>
          <FormField id={`${id}-variants`} label={t("software.manage.variants")}>
            {(field) => (
              <Input
                {...field}
                value={draft.variants}
                placeholder="+mpi precision=double"
                onChange={(e) => update("variants", e.target.value)}
                data-testid="software-usecase-spec-variants"
              />
            )}
          </FormField>
        </div>
      </SheetBody>
      <SheetFooter className="flex justify-end">
        <SheetClose asChild>
          <Button type="button" variant="outline">
            {t("common.cancel")}
          </Button>
        </SheetClose>
        <SheetClose asChild>
          <Button
            type="button"
            disabled={needsConfirmation && confirmedVersion !== draft.version}
            onClick={() => onApply(draft)}
          >
            <Save />
            {t("software.manage.applySpec")}
          </Button>
        </SheetClose>
      </SheetFooter>
    </>
  );
}

function SpackMetadataChoices({
  metadata,
  version: selectedVersion,
  onSoftwareVersionChange,
  onVariantsChange,
  variants,
}: {
  metadata: SpackPackageMetadata;
  version: string;
  onSoftwareVersionChange: (value: string) => void;
  onVariantsChange: (value: string) => void;
  variants: string;
}) {
  const { t } = useTranslation();
  const visibleVersions = metadata.versions.slice(0, 10);
  return (
    <div className="kq-field-grid border-t border-border pt-4">
      <div className="text-sm font-semibold">{t("software.manage.packageMetadata")}</div>
      {visibleVersions.length > 0 ? (
        <div className="kq-form-field">
          <div className="kq-field-label text-sm">{t("software.manage.versions")}</div>
          <div className="flex flex-wrap gap-2">
            {visibleVersions.map((version) => (
              <Button
                key={version}
                type="button"
                variant={selectedVersion === version ? "default" : "outline"}
                aria-pressed={selectedVersion === version}
                className="h-auto min-h-8 max-w-full whitespace-normal [overflow-wrap:anywhere]"
                size="sm"
                onClick={() => onSoftwareVersionChange(version)}
              >
                {version}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      {metadata.variants.length > 0 ? (
        <div className="grid min-w-0 gap-3">
          <div className="kq-field-label text-sm">{t("software.manage.variants")}</div>
          {metadata.variants.map((variant) => (
            <VariantChoice
              key={variant.name}
              onVariantsChange={onVariantsChange}
              variant={variant}
              variants={variants}
            />
          ))}
        </div>
      ) : null}
      {metadata.provides.length > 0 || metadata.dependencies.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {[
            ...metadata.provides.map((item) => `provides:${item}`),
            ...metadata.dependencies.map((item) => `dep:${item}`),
          ].map((item) => (
            <Badge key={item} variant="outline">
              {item}
            </Badge>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function VariantChoice({
  onVariantsChange,
  variant,
  variants,
}: {
  onVariantsChange: (value: string) => void;
  variant: SpackVariantMetadata;
  variants: string;
}) {
  const values = variant.values.length > 0 ? variant.values : ["+", "~"];
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <div className="min-w-0">
          <div className="font-mono text-xs font-semibold">{variant.name}</div>
          {variant.description ? (
            <div className="mt-1 text-xs text-muted-foreground">{variant.description}</div>
          ) : null}
        </div>
        {variant.default ? <Badge variant="outline">default:{variant.default}</Badge> : null}
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {values.map((value) => {
          const token =
            value === "+" || value === "~" ? `${value}${variant.name}` : `${variant.name}=${value}`;
          const active = variants.split(/\s+/).includes(token);
          return (
            <Button
              key={token}
              type="button"
              aria-pressed={active}
              variant={active ? "default" : "outline"}
              className="h-auto min-h-8 max-w-full whitespace-normal [overflow-wrap:anywhere]"
              size="sm"
              onClick={() => onVariantsChange(setVariantToken(variants, variant.name, token))}
            >
              {token}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

function CompilerParseBox({ onCompilerChange }: { onCompilerChange: (value: string) => void }) {
  const { t } = useTranslation();
  const sourceId = useId();
  const [source, setSource] = useState("");
  const [compilers, setCompilers] = useState<SpackCompilerMetadata[]>([]);
  const [error, setError] = useState<string | null>(null);
  const currentParse = useRef<symbol | null>(null);
  useLayoutEffect(
    () => () => {
      currentParse.current = null;
    },
    [],
  );
  const parse = async () => {
    const request = Symbol();
    currentParse.current = request;
    setError(null);
    try {
      const parsed = await parseSpackCompilers(source);
      if (currentParse.current === request) setCompilers(parsed);
    } catch (err) {
      if (currentParse.current === request) {
        setError(toUserFacingError(err, t("software.unreachable")));
      }
    }
  };
  return (
    <div className="grid min-w-0 gap-2 border-t border-border pt-4">
      <label htmlFor={sourceId} className="text-sm font-semibold">
        {t("software.manage.compilerParser")}
      </label>
      <Textarea
        id={sourceId}
        value={source}
        onChange={(e) => {
          currentParse.current = null;
          setSource(e.target.value);
          setCompilers([]);
          setError(null);
        }}
        placeholder={t("software.manage.compilerParserPlaceholder")}
        className="min-h-20 font-mono text-xs"
        data-testid="software-usecase-compiler-source"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={parse} disabled={!source.trim()}>
          {t("software.manage.parseCompiler")}
        </Button>
        {error ? (
          <span role="alert" className="text-xs text-status-failed [overflow-wrap:anywhere]">
            {error}
          </span>
        ) : null}
      </div>
      {compilers.length > 0 ? (
        <div className="flex flex-wrap gap-2" data-testid="software-usecase-compiler-options">
          {compilers.map((compiler) => (
            <Button
              key={compiler.spec}
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onCompilerChange(compiler.spec)}
            >
              {compiler.spec}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function setVariantToken(current: string, variantName: string, token: string): string {
  const tokens = current
    .split(/\s+/)
    .filter((item) => item.length > 0)
    .filter(
      (item) =>
        item !== `+${variantName}` &&
        item !== `~${variantName}` &&
        !item.startsWith(`${variantName}=`),
    );
  return [...tokens, token].join(" ");
}
