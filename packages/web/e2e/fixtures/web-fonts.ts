import { resolve } from "node:path";
import type { Page } from "patchright/test";

// Offline fixtures inject Vite's CSS after navigation. Serve its fonts from that same build.
export async function serveWebFonts(page: Page) {
  const origin = new URL(page.url()).origin;
  await page.route(
    (url) => url.origin === origin && /^\/assets\/[\w-]+\.woff2$/.test(url.pathname),
    async (route) => {
      const request = route.request();
      if (request.resourceType() !== "font") return route.fallback();
      const filename = new URL(request.url()).pathname.slice("/assets/".length);
      await route.fulfill({
        path: resolve(import.meta.dirname, "../../dist/assets", filename),
        contentType: "font/woff2",
      });
    },
  );
}
