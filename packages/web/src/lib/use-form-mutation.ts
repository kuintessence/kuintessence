import { type UseMutationOptions, useMutation } from "@tanstack/react-query";
import { useRef } from "react";

// React Query reports isPending asynchronously. Claim the form synchronously
// and keep it locked through the caller's cache refresh, including on errors.
export function useFormMutation<Result, Input = void>(
  options: UseMutationOptions<Result, Error, Input>,
) {
  const inFlight = useRef(false);
  const { mutateAsync: _mutateAsync, ...mutation } = useMutation({
    ...options,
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
    inFlight.current = true;
    mutation.mutate(...args);
  }

  return { ...mutation, mutate };
}
