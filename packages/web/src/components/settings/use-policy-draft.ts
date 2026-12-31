import { useState } from "react";

// Background refreshes may update untouched settings while an administrator is editing.
export function usePolicyDraft<Policy extends object>(saved: Policy) {
  const [edits, setEdits] = useState<Partial<Policy>>({});
  const changedFields = Object.keys(edits) as Array<keyof Policy>;
  const dirty = changedFields.some((field) => edits[field] !== saved[field]);

  function update<Field extends keyof Policy>(field: Field, value: Policy[Field]) {
    setEdits((previous) => {
      const next = { ...previous };
      if (value === saved[field]) {
        delete next[field];
      } else {
        next[field] = value;
      }
      return next;
    });
  }

  return { draft: { ...saved, ...edits }, dirty, update, reset: () => setEdits({}) };
}
