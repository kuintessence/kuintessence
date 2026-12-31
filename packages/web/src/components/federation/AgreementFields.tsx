import { FederationAgreementSchema } from "@kuintessence/shared/federation";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { Button } from "../ui/button";
import { FormField } from "../ui/form-field";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";

type Field = {
  type: string;
  const?: number | string;
  enum?: string[];
  properties?: Record<string, Field>;
  required?: string[];
  items?: Field;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
};
type Value = string | number | Value[] | Draft;
export interface Draft {
  [key: string]: Value;
}

export function parseTermsJson(json: string, t: TFunction) {
  if (new TextEncoder().encode(json).length > 550000) {
    return { error: t("federation.agreements.tooLarge") };
  }
  try {
    const value: unknown = JSON.parse(json);
    return { value };
  } catch {
    return { error: t("federation.agreements.invalidJson") };
  }
}

export function agreementValidationMessage(
  issues: z.core.$ZodIssue[],
  t: TFunction,
  source: "json" | "fields",
): string {
  const fields = issues
    .slice(0, 3)
    .map((issue) => agreementIssueLabel(issue, t, source))
    .join(", ");
  return source === "fields" ? fields : t("federation.agreements.invalidTerms", { fields });
}

function agreementIssueLabel(
  issue: z.core.$ZodIssue,
  t: TFunction,
  source: "json" | "fields",
): string {
  if (issue.code === "unrecognized_keys") {
    const fields = issue.keys
      .slice(0, 3)
      .map((key) => JSON.stringify([...issue.path, key].join(".")))
      .join(", ");
    return t("federation.agreements.removeUnsupportedFields", { fields });
  }
  if (!issue.path.length) {
    return issue.code === "custom" ? issue.message : t("federation.agreements.objectRequired");
  }
  const names = issue.path.map((part) => {
    if (typeof part === "number") return String(part + 1);
    if (part === "agreement") return t("federation.agreements.agreements");
    if (part === "domainId") return t("federation.commercial.domain");
    if (part === "prices" || part === "amount" || part === "perQuantity") {
      return t(`federation.commercial.${part}`);
    }
    return t(`federation.agreements.fields.${String(part)}`, { defaultValue: String(part) });
  });
  const field = names.join(" › ");
  const path = issue.path.join(".");
  const label = source === "json" && path !== field ? `${field} (${path})` : field;
  const name = issue.path.at(-1);
  if (issue.code === "custom") {
    if (name === "maxTaskAmount") {
      const message = t("federation.limitExceedsBudget");
      return source === "json" ? `${message} (${path})` : message;
    }
    return t(`federation.agreements.constraints.${String(name)}`, {
      label,
      defaultValue: issue.message,
    });
  }
  if (
    name === "budgetLimit" ||
    name === "maxTaskAmount" ||
    name === "maxOutstandingAmount" ||
    name === "amount"
  ) {
    return t(
      issue.code === "invalid_type"
        ? "federation.agreements.amountStringRequired"
        : "federation.agreements.amountRequired",
      { label },
    );
  }
  if (issue.code === "invalid_format" && issue.format === "uuid") {
    return t("federation.uuidRequired", { label });
  }
  if (issue.code === "invalid_type") {
    return t(`federation.agreements.expected.${issue.expected}`, { label, defaultValue: label });
  }
  if (issue.code === "too_small" && issue.origin === "number") {
    return t("federation.agreements.minimum", { label, value: issue.minimum });
  }
  if (issue.code === "too_big" && issue.origin === "number") {
    return t("federation.agreements.maximum", { label, value: issue.maximum });
  }
  return source === "fields" ? t("federation.agreements.invalidTerms", { fields: label }) : label;
}

const schema = z.toJSONSchema(FederationAgreementSchema) as Field;
function initial(field: Field): Value {
  if (field.const !== undefined) return field.const;
  if (field.enum) return field.enum[0] ?? "";
  if (field.items) {
    const item = field.items;
    return Array.from({ length: field.minItems ?? 0 }, () => initial(item));
  }
  if (field.properties) {
    const entries = Object.entries(field.properties).filter(([name]) =>
      field.required?.includes(name),
    );
    return Object.fromEntries(entries.map(([name, child]) => [name, initial(child)]));
  }
  return "";
}

export function newAgreementDraft(siteId: string): Draft {
  return {
    ...(initial(schema) as Draft),
    sourceSiteId: siteId,
    agreementRevisionId: crypto.randomUUID(),
  };
}

export function AgreementFields({
  draft,
  invalid,
  onChange,
  supportedModes,
  disabled,
}: {
  draft: Draft;
  invalid: { path: string; message: string } | null;
  onChange: (draft: Draft) => void;
  supportedModes: readonly string[];
  disabled: boolean;
}) {
  const { t } = useTranslation();
  function render(
    name: string,
    field: Field,
    value: Value,
    update: (value: Value) => void,
    path: string,
  ) {
    const label = t(`federation.agreements.fields.${name}`);
    if (field.const !== undefined) return null;
    if (field.items && Array.isArray(value)) {
      const item = field.items;
      return (
        <fieldset className="space-y-3">
          <legend className="font-medium">{label}</legend>
          {value.map((row, index) => {
            const location = `${path}.${index}`;
            return (
              <fieldset key={location} className="space-y-2 border-l border-border pl-3">
                <legend>
                  {label} {index + 1}
                </legend>
                {renderObject(
                  item,
                  row as Draft,
                  (next) => update(value.map((v, i) => (i === index ? next : v))),
                  location,
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={value.length <= (field.minItems ?? 0)}
                  onClick={() => update(value.filter((_, i) => i !== index))}
                >
                  {t("federation.agreements.removeRow", { number: index + 1 })}
                </Button>
              </fieldset>
            );
          })}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={value.length >= (field.maxItems ?? Infinity)}
            onClick={() => update([...value, initial(item)])}
          >
            {t("federation.agreements.addRow", { name: label })}
          </Button>
        </fieldset>
      );
    }
    if (field.properties)
      return (
        <fieldset className="space-y-2">
          <legend className="font-medium">{label}</legend>
          {renderObject(field, value as Draft, update, path)}
        </fieldset>
      );
    const error = invalid?.path === path ? invalid.message : undefined;
    if (field.enum) {
      const options = name === "kind" ? ["workflow", "script"] : field.enum;
      return (
        <FormField label={label} error={error}>
          {(control) => (
            <NativeSelect
              {...control}
              name={path}
              value={String(value)}
              onChange={(e) => update(e.target.value)}
            >
              {options.map((option) => (
                <option
                  key={option}
                  value={option}
                  disabled={name === "mode" && !supportedModes.includes(option)}
                >
                  {name === "mode" ? t(`federation.agreements.modes.${option}`) : option}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
      );
    }
    const numeric = field.type === "integer";
    return (
      <FormField label={label} error={error}>
        {(control) => (
          <Input
            {...control}
            name={path}
            type={numeric ? "number" : "text"}
            min={field.minimum}
            max={field.maximum}
            maxLength={field.maxLength}
            value={String(value)}
            onChange={(e) =>
              update(numeric && e.target.value !== "" ? e.target.valueAsNumber : e.target.value)
            }
          />
        )}
      </FormField>
    );
  }
  function renderObject(
    field: Field,
    object: Draft,
    update: (value: Draft) => void,
    parent: string,
  ): React.ReactNode {
    return (
      <div className="grid items-start gap-3 sm:grid-cols-2">
        {Object.entries(field.properties ?? {}).map(([name, child]) => {
          if (
            child.const !== undefined ||
            (name === "attestationLimits" && draft.mode !== "bilateral_attested")
          )
            return null;
          const path = parent ? `${parent}.${name}` : name;
          const change = (value: Value) => {
            const next = { ...object, [name]: value };
            if (name === "mode" && value !== "bilateral_attested") delete next.attestationLimits;
            update(next);
          };
          const optional = !field.required?.includes(name);
          return (
            <div
              key={name}
              className={child.items || child.properties ? "space-y-2 sm:col-span-2" : undefined}
            >
              {optional ? (
                <label className="flex gap-2">
                  <input
                    type="checkbox"
                    checked={object[name] !== undefined}
                    onChange={(e) => {
                      if (e.target.checked) change(initial(child));
                      else {
                        const next = { ...object };
                        delete next[name];
                        update(next);
                      }
                    }}
                  />
                  {t("federation.agreements.enableField", {
                    name: t(`federation.agreements.fields.${name}`),
                  })}
                </label>
              ) : null}
              {object[name] !== undefined && render(name, child, object[name], change, path)}
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <fieldset disabled={disabled} className="space-y-3 text-sm">
      {renderObject(schema, draft, onChange, "")}
    </fieldset>
  );
}
