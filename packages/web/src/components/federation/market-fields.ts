// These forms submit uncontrolled inputs through FormData. Controlled pickers are tracked separately.
export function marketFieldsChanged(form: HTMLFormElement) {
  return Array.from(form.elements).some((field) => {
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      return field.value !== field.defaultValue;
    }
    return (
      field instanceof HTMLSelectElement && field.name === "template" && field.selectedIndex > 0
    );
  });
}
