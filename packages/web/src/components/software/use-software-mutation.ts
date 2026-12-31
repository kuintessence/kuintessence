import type { UseMutationOptions } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useFormMutation } from "../../lib/use-form-mutation";

// Never queue a publication for automatic reconnect.
export function useSoftwareMutation<Result, Input = void>(
  options: UseMutationOptions<Result, Error, Input>,
) {
  const { t } = useTranslation();
  const mutation = useFormMutation({
    ...options,
    networkMode: "always",
    retry: false,
  });

  function mutate(...args: Parameters<typeof mutation.mutate>) {
    if (navigator.onLine === false) {
      toast.error(t("software.manage.offlineWrite"));
      return;
    }
    mutation.mutate(...args);
  }

  return { ...mutation, mutate };
}
