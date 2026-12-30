import DefaultTheme from "vitepress/theme";
import "./tables.css";

// Local search is mounted in a portal. Return keyboard users to the
// search button when Escape closes it without navigating to a result.
function restoreSearchFocus(event: KeyboardEvent) {
  if (event.key !== "Escape" || !document.querySelector(".VPLocalSearchBox")) return;
  const trigger = document.querySelector<HTMLButtonElement>(".DocSearch-Button");
  requestAnimationFrame(() => {
    if (document.activeElement === document.body && !document.querySelector(".VPLocalSearchBox")) {
      trigger?.focus({ preventScroll: true });
    }
  });
}

export default {
  extends: DefaultTheme,
  enhanceApp() {
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", restoreSearchFocus, true);
    }
  },
};
