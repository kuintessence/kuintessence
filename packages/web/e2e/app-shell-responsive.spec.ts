import { expect, test } from "patchright/test";

const username = "w".repeat(62);
const email = `${username}@${"science-lab.".repeat(4)}example.test`;

test.beforeEach(async ({ page }) => {
  await page.addInitScript((address) => {
    localStorage.setItem("kq_email", address);
    localStorage.setItem("kq_role", "user");
    localStorage.setItem("kq_session", "cookie");
    localStorage.setItem("kq.lang", navigator.language.startsWith("zh") ? "zh" : "en");
  }, email);
  await page.route("**/api/me/capabilities", (route) =>
    route.fulfill({
      json: {
        activeContextId: "personal",
        capabilities: ["workflow.submit", "workspace.consumer.access"],
        contexts: [{ id: "personal", type: "personal" }],
        devicePolicy: { highRiskMutations: "desktop-only", mobileMode: "observe-approve" },
        principal: { userId: null, email, role: "user" },
      },
    }),
  );
  await page.route("**/api/branding", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/jobs?*", (route) => route.fulfill({ json: { jobs: [], total: 0 } }));
});

for (const [width, locale, label] of [
  [320, "zh-CN", `账户菜单，${username}`],
  [1024, "en-US", `Account menu for ${username}`],
] as const) {
  test.describe(`long account at ${width}px`, () => {
    test.use({ viewport: { width, height: 740 }, locale });

    test("keeps the trigger and complete address inside the viewport", async ({ page }) => {
      await page.goto("/jobs");
      const trigger = page.getByTestId("user-menu");
      await expect(trigger).toHaveAccessibleName(label);
      await expect(trigger).toBeInViewport({ ratio: 1 });
      await trigger.focus();
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu");
      await expect(menu).toBeInViewport({ ratio: 1 });
      const bounds = await menu.boundingBox();
      if (!bounds) throw new Error("Account menu has no bounds");
      expect(bounds.x).toBeGreaterThanOrEqual(8);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 8);
      await expect(menu.getByText(username, { exact: true })).toBeVisible();
      const address = menu.getByText(email, { exact: true });
      await expect(address).toBeVisible();
      expect(await address.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(menu.getByTestId("user-settings")).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(trigger).toBeFocused();
    });
  });
}

test.describe("workspace loading screen in dark mode", () => {
  test.use({ colorScheme: "dark" });

  for (const custom of [false, true]) {
    test(`preserves the ${custom ? "custom" : "built-in"} logo treatment`, async ({ page }) => {
      if (custom) {
        await page.route("**/api/branding", (route) =>
          route.fulfill({ json: { logoUrl: "/branding/logo.svg" } }),
        );
      }
      await page.route("**/api/me/capabilities", (route) =>
        route.fulfill({ status: 503, json: { error: "unavailable" } }),
      );
      await page.goto("/jobs");
      const overlay = page.getByTestId("capability-loading-overlay");
      await expect(overlay.getByRole("button")).toBeVisible();
      const logo = overlay.locator("img");
      if (custom) await expect(logo).toHaveAttribute("src", "/branding/logo.svg");
      await expect(logo).toHaveCSS("filter", custom ? "none" : "invert(1)");
    });
  }
});
