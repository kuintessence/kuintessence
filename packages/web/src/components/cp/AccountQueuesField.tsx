import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCpQueues } from "../../lib/use-cp-queues";
import { Input } from "../ui/input";

export function parseAccountQueues(value: string) {
  return [
    ...new Set(
      value
        .split(/[,，]/)
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ];
}

export function AccountQueuesField({
  agentId,
  initialQueues = [],
  disabled,
}: {
  agentId: string;
  initialQueues?: string[];
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [value, setValue] = useState(initialQueues.join(", "));
  const query = useCpQueues();
  const registered = new Set<string>();
  for (const queue of query.data ?? []) {
    const name = queue.queueName ?? queue.resolvedQueueName;
    if (queue.agentId === agentId && name && queue.enabled) registered.add(name);
  }
  const unknown = parseAccountQueues(value).filter((name) => !registered.has(name));
  return (
    <div className="grid gap-2 text-sm sm:col-span-2">
      <label htmlFor={id}>{t("cp.accounts.registration.allowedQueues")}</label>
      <Input
        id={id}
        name="allowedQueues"
        value={value}
        maxLength={4096}
        disabled={disabled}
        onChange={(event) => setValue(event.target.value)}
        aria-describedby={`${id}-hint`}
      />
      <p id={`${id}-hint`} className="text-muted-foreground">
        {t("cp.accounts.registration.emptyQueuesHint")}
        {registered.size > 0 &&
          t("cp.accounts.registration.registered", { names: [...registered].join(", ") })}
      </p>
      {unknown.length > 0 && (
        <label key={JSON.stringify([unknown, query.isPending])} className="flex items-center gap-2">
          <input type="checkbox" required disabled={disabled} />
          {t("cp.accounts.registration.unverified", { names: unknown.join(", ") })}
        </label>
      )}
    </div>
  );
}
