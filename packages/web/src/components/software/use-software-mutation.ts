import { type UseMutationOptions, useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

// React Query notifies the form asynchronously. Claim the click before a second
// submit event can run, and never queue a publication for automatic reconnect.
export function useSoftwareMutation<Result, Input = void>(
  options: UseMutationOptions<Result, Error, Input>,
) {
  const { t } = useTranslation();
  const inFlight = useRef(false);
  const mutation = useMutation({
    ...options,
    networkMode: "always",
    retry: false,
    onSettled: async (...args) => {
      try {
        await options.onSettled?.(...args);
      } finally {
        inFlight.current = false;
      }
    },
  });

  function mutate(...args: Parameters<typeof mutation.mutate>) {
    if (inFlight.current) return;
    if (navigator.onLine === false) {
      toast.error(t("software.manage.offlineWrite"));
      return;
    }
    inFlight.current = true;
    mutation.mutate(...args);
  }

  return { ...mutation, mutate };
}
