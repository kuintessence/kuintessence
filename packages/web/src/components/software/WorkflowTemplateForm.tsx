import { GitBranch } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WorkflowTemplateCreate } from "../../lib/software-client";
import { parsePublishedWorkflowTemplate } from "../../lib/workflow-parser";
import { Button } from "../ui/button";
import { FormField } from "../ui/form-field";
import { Input, Textarea } from "../ui/input";
import { optionalText, parseTagInput } from "./software-fields";

export function WorkflowTemplateForm({
  isPending = false,
  onSubmit,
}: {
  isPending?: boolean;
  onSubmit: (payload: WorkflowTemplateCreate) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [name, setName] = useState("");
  const [version, setVersion] = useState("0.1.0");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [yamlContent, setYamlContent] = useState("");
  const missing = t("software.manage.requiredField");
  const yamlError = !yamlContent.trim()
    ? missing
    : attempted && !parsePublishedWorkflowTemplate(yamlContent).ok
      ? t("software.manage.checkTemplate")
      : null;
  return (
    <form
      noValidate
      className="kq-field-grid grid-cols-1"
      data-testid="software-template-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (isPending) return;
        setAttempted(true);
        const invalid = !name.trim()
          ? "name"
          : !version.trim()
            ? "version"
            : !parsePublishedWorkflowTemplate(yamlContent).ok
              ? "yamlContent"
              : null;
        if (invalid) {
          document.getElementById(`${id}-${invalid}`)?.focus();
          return;
        }
        onSubmit({
          name: name.trim(),
          version: version.trim(),
          description: optionalText(description),
          yamlContent,
          tags: parseTagInput(tags),
        });
      }}
    >
      <div className="kq-field-grid md:grid-cols-[minmax(0,1fr)_10rem]">
        <FormField
          id={`${id}-name`}
          error={attempted && !name.trim() && missing}
          label={t("software.manage.templateName")}
        >
          {(field) => (
            <Input {...field} required value={name} onChange={(e) => setName(e.target.value)} />
          )}
        </FormField>
        <FormField
          id={`${id}-version`}
          error={attempted && !version.trim() && missing}
          label={t("software.manage.version")}
        >
          {(field) => (
            <Input
              {...field}
              required
              value={version}
              onChange={(e) => setVersion(e.target.value)}
            />
          )}
        </FormField>
      </div>
      <FormField id={`${id}-description`} label={t("software.manage.description")}>
        {(field) => (
          <Input {...field} value={description} onChange={(e) => setDescription(e.target.value)} />
        )}
      </FormField>
      <FormField id={`${id}-tags`} label={t("software.manage.tags")}>
        {(field) => (
          <Input
            {...field}
            placeholder="demo"
            value={tags}
            onChange={(e) => setTags(e.target.value)}
          />
        )}
      </FormField>
      <FormField
        id={`${id}-yamlContent`}
        error={attempted && yamlError}
        label={t("software.detail.yamlSource")}
      >
        {(field) => (
          <Textarea
            {...field}
            required
            value={yamlContent}
            onChange={(e) => setYamlContent(e.target.value)}
            placeholder={t("software.manage.yamlPlaceholder")}
            className="min-h-28 font-mono text-xs"
          />
        )}
      </FormField>
      <div className="flex justify-end border-t border-border pt-4">
        <Button type="submit" className="w-full sm:w-auto" disabled={isPending}>
          <GitBranch />
          {t("software.manage.publish")}
        </Button>
      </div>
    </form>
  );
}
