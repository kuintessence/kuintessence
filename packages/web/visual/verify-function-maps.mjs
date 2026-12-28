import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "patchright";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const review = path.join(project, ".impeccable/review");
const build = path.join(review, "function-maps-build/function-maps.html");
const catalog = JSON.parse(
  await fs.readFile(
    path.join(project, "packages/web/src/components/function-maps/catalog.json"),
    "utf8",
  ),
);
const widths = process.env.KQ_MAP_WIDTH ? [Number(process.env.KQ_MAP_WIDTH)] : [1440, 390, 320];
assert.ok(widths.every((width) => [1440, 390, 320].includes(width)));
const themes = process.env.KQ_MAP_THEME ? [process.env.KQ_MAP_THEME] : ["light", "dark"];
assert.ok(themes.every((theme) => ["light", "dark"].includes(theme)));
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.KQ_CHROMIUM_PATH ??
    "/root/.cache/ms-playwright/chromium-1223/chrome-linux64/chrome",
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 770 } });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.route("**/*", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/") return route.fulfill({ path: build });
    if (/^\/assets\/[\w.-]+$/.test(pathname)) {
      return route.fulfill({ path: path.join(path.dirname(build), pathname) });
    }
    return route.abort();
  });
  await page.goto("http://function-maps.test/");
  await page.locator("[data-map-id]").waitFor();
  let renders = 0;
  let activations = 0;
  const captures = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 770 });
    for (const theme of themes) {
      await page.getByLabel("Theme", { exact: true }).selectOption(theme);
      for (const language of ["zh", "en"]) {
        await page.getByLabel("Language", { exact: true }).selectOption(language);
        for (const model of catalog) {
          await page.getByLabel("Map", { exact: true }).selectOption(model.id);
          const root = page.locator(`[data-map-id="${model.id}"]`);
          await root.waitFor({ state: "attached" });
          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
            `${model.id}: page overflow at ${width}`,
          );
          renders++;
          if (width < 768) {
            assert.equal(
              await root.isVisible(),
              false,
              `${model.id}: map must be hidden at ${width}`,
            );
            assert.equal(await page.locator(".function-map-mobile-node").count(), 0);
            continue;
          }
          assert.ok(await root.isVisible());
          assert.equal(await root.locator("details").count(), 0);
          const canvas = root.locator(".function-map-canvas");
          assert.ok(
            await canvas.evaluate(
              (el) =>
                el.scrollWidth <= el.clientWidth &&
                el.scrollHeight <= el.clientHeight &&
                el.clientHeight <= Math.min(360, window.innerHeight * 0.46) + 1,
            ),
            `${model.id}: map does not fit`,
          );
          const region = page.locator('[data-kq-surface="region"]').first();
          assert.ok(
            await region.evaluate((el) => {
              const style = getComputedStyle(el);
              return (
                style.borderRadius === "0px" &&
                style.borderTopWidth === "0px" &&
                style.backgroundColor === "rgba(0, 0, 0, 0)"
              );
            }),
            "page must have no card shell",
          );
          const processMap = model.type === "process";
          const connections = root.locator(
            processMap ? '[data-helpful-flow="edge"]' : ".function-map-connection",
          );
          if (processMap) {
            const definition = JSON.parse(
              await fs.readFile(
                path.join(
                  project,
                  "packages/web/src/components/function-maps/flows",
                  `${model.id}.flow.json`,
                ),
                "utf8",
              ),
            );
            await root.locator('[data-fit="fit"] [data-view="diagram"]').waitFor();
            assert.equal(await connections.count(), definition.paths.length, model.id);
            const conditions = await root.locator(".helpful-flow-edge-label").allTextContents();
            assert.deepEqual(
              conditions.sort(),
              definition.paths
                .map(({ label }) => (language === "zh" ? label : model.conditions[label].en))
                .sort(),
              model.id,
            );
            assert.ok(
              await root
                .locator('[data-helpful-flow="viewport"]')
                .evaluate(
                  (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
                ),
              `${model.id}: unexpected internal scroll`,
            );
          } else {
            assert.ok(
              await canvas.evaluate((element) => {
                const frame = element.getBoundingClientRect();
                const paths = element.querySelectorAll(".function-map-connection");
                for (const path of paths) {
                  const box = path.getBoundingClientRect();
                  if (
                    box.left < frame.left ||
                    box.top < frame.top ||
                    box.right > frame.right ||
                    box.bottom > frame.bottom
                  )
                    return false;
                }
                const items = element.querySelectorAll(".function-map-node, .function-map-edge");
                for (const label of element.querySelectorAll(".function-map-edge")) {
                  const text = label.getBoundingClientRect();
                  const bounds = label.closest("foreignObject").getBoundingClientRect();
                  if (text.width > bounds.width + 1 || text.height > bounds.height + 1)
                    return false;
                  for (const item of items) {
                    if (item === label) continue;
                    const box = item.getBoundingClientRect();
                    if (
                      text.left < box.right &&
                      text.right > box.left &&
                      text.top < box.bottom &&
                      text.bottom > box.top
                    )
                      return false;
                  }
                }
                return true;
              }),
              `${model.id}: clipped connection or overlapping relationship label`,
            );
          }
          assert.ok(
            await connections.evaluateAll((nodes) =>
              nodes.every(
                (el) =>
                  getComputedStyle(el).stroke !== "none" &&
                  parseFloat(getComputedStyle(el).strokeWidth) > 0,
              ),
            ),
            `${model.id}: invisible connection`,
          );
          const nodes = root.locator(
            processMap ? 'button[data-helpful-flow="node"]' : "foreignObject button",
          );
          if (processMap) {
            assert.equal(await nodes.count(), Object.keys(model.details).length, model.id);
            if (model.id === "G01") {
              const rows = await nodes.evaluateAll((buttons) =>
                buttons.map((button) => button.getBoundingClientRect().top),
              );
              assert.notEqual(rows.at(0), rows.at(-1), "long process should wrap");
            }
          }
          assert.ok(
            await nodes.evaluateAll((buttons) =>
              buttons.every((button) => {
                const icon = button.querySelector("svg[data-function-map-icon]");
                return (
                  icon &&
                  icon.namespaceURI === "http://www.w3.org/2000/svg" &&
                  icon.children.length > 0 &&
                  button.scrollHeight <= button.clientHeight
                );
              }),
            ),
            `${model.id}: clipped node content or missing icon`,
          );
          const before = await root.boundingBox();
          for (let i = 0; i < (await nodes.count()); i++) {
            await nodes.nth(i).click();
            const dialog = page.getByRole("dialog");
            await dialog.waitFor();
            assert.ok(
              await dialog.evaluate((el) => {
                const bounds = el.getBoundingClientRect();
                return (
                  bounds.top >= 0 &&
                  bounds.left >= 0 &&
                  bounds.bottom <= window.innerHeight &&
                  bounds.right <= window.innerWidth
                );
              }),
              `${model.id}: popup exceeds viewport`,
            );
            assert.equal(await dialog.getByRole("heading").count(), 1);
            assert.equal(
              (await root.boundingBox()).height,
              before.height,
              "popup must not expand the map",
            );
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "hidden" });
            await page.waitForFunction(
              (element) => document.activeElement === element,
              await nodes.nth(i).elementHandle(),
              { timeout: 2000 },
            );
            activations++;
          }
          if (language === "zh" && ["G10", "D01", "G01", "T01", "G25"].includes(model.id)) {
            const file = `${model.id}-flat-${theme}-${width}.png`;
            await page.screenshot({
              path: path.join(review, file),
              fullPage: true,
              animations: "disabled",
            });
            captures.push(file);
            if (model.id === "G10") {
              await nodes.last().click();
              const popup = `${model.id}-popup-${theme}-${width}.png`;
              await page.screenshot({ path: path.join(review, popup), animations: "disabled" });
              captures.push(popup);
              await page.keyboard.press("Escape");
            }
          }
        }
      }
    }
  }
  await page.setViewportSize({ width: 1440, height: 770 });
  await page.getByLabel("Language", { exact: true }).selectOption("en");
  await page.getByLabel("Map", { exact: true }).selectOption("G10");
  const canvas = page.locator(".function-map-canvas");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const appearance = page.locator("summary", { hasText: "Appearance" });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await appearance.click();
  await page.getByRole("combobox", { name: "Connections", exact: true }).selectOption("flow");
  await page.getByRole("combobox", { name: "Line color", exact: true }).selectOption("brand");
  await page.getByRole("slider", { name: /Line width/ }).focus();
  await page.keyboard.press("End");
  await page.getByRole("slider", { name: /Flow duration/ }).focus();
  await page.keyboard.press("Home");
  for (let step = 0; step < 6; step++) await page.keyboard.press("ArrowRight");
  await save.click();
  for (const [mapId, edge, animation] of [
    ["G10", ".function-map-flow", "function-map-flow"],
    ["G01", '[data-helpful-flow="edge"][data-animated]', "helpful-flow-flow"],
  ]) {
    await page.getByLabel("Map", { exact: true }).selectOption(mapId);
    const line = page.locator(edge).first();
    await line.waitFor({ state: "attached" });
    assert.ok(
      await line.evaluate((element, animationName) => {
        const style = getComputedStyle(element);
        return (
          style.animationName === animationName &&
          style.animationDuration === "4s" &&
          style.strokeWidth === "3px" &&
          style.stroke !== "none"
        );
      }, animation),
      `${mapId}: motion preferences not applied`,
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await line.evaluate((element) => getComputedStyle(element).animationName), "none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
  await page.getByRole("combobox", { name: "Connections", exact: true }).selectOption("static");
  await save.click();
  await appearance.click();
  assert.equal(await page.locator('[data-helpful-flow="edge"][data-animated]').count(), 0);
  for (const [mapId, selector] of [
    ["G01", 'button[data-helpful-flow="node"]'],
    ["G10", "foreignObject button"],
  ]) {
    await page.setViewportSize({ width: 1440, height: 770 });
    await page.getByLabel("Map", { exact: true }).selectOption(mapId);
    assert.equal(await page.locator(".function-map-flow").count(), 0);
    const nodes = page.locator(selector);
    await nodes.first().focus();
    if (mapId === "G01") {
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("data-id") === "g01.n2",
      );
    }
    const node = nodes.nth(mapId === "G01" ? 1 : 0);
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor();
    await page.waitForTimeout(200);
    await page.mouse.click(8, 8);
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.evaluate(() => {
      const tail = document.createElement("div");
      tail.id = "wheel-check";
      tail.style.height = "1200px";
      document.body.append(tail);
    });
    await canvas.hover();
    await page.mouse.wheel(0, 180);
    await page.waitForFunction(() => window.scrollY > 0);
    assert.equal(await canvas.evaluate((el) => el.scrollTop), 0, "wheel must scroll the page");
    await page.evaluate(() => {
      document.getElementById("wheel-check")?.remove();
      window.scrollTo(0, 0);
    });
    await node.click();
    await page.getByRole("dialog").waitFor();
    await page.setViewportSize({ width: 767, height: 770 });
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.equal(await page.locator("[data-map-id]").isVisible(), false);
  }
  await page.setViewportSize({ width: 1440, height: 770 });
  await page.getByLabel("Map", { exact: true }).selectOption("G04");
  await page.setViewportSize({ width: 768, height: 420 });
  // Compact access conditions now fit inline. Exercise the full-flow dialog with both job paths.
  await page.locator('[data-map-id="G04"] [data-fit="fit"]').waitFor();
  await page.getByLabel("Map", { exact: true }).selectOption("G01");
  await page.setViewportSize({ width: 768, height: 350 });
  const openFull = page.locator('button[data-helpful-flow="trigger"]');
  const fullNode = page
    .locator('[data-helpful-flow="panel"] button[data-helpful-flow="node"]')
    .first();
  await openFull.click();
  await fullNode.click();
  const entrance = page.getByRole("button", { name: "Open existing entrance" });
  await entrance.waitFor();
  await page.keyboard.press("Escape");
  await entrance.waitFor({ state: "hidden" });
  await page.waitForFunction(
    (element) => document.activeElement === element,
    await fullNode.elementHandle(),
  );
  await fullNode.click();
  await entrance.click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await openFull.click();
  await fullNode.waitFor();
  await page.setViewportSize({ width: 767, height: 420 });
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1440, height: 770 });
  await page.getByLabel("Map", { exact: true }).selectOption("G05");
  for (const state of ["loading", "forbidden", "error", "ready"]) {
    await page.getByLabel("Demo state", { exact: true }).selectOption(state);
    assert.equal(await page.locator("[data-map-id=G05]").count(), 1);
  }
  assert.deepEqual(errors, []);
  const report = {
    renders,
    activations,
    widths,
    themes,
    languages: ["zh", "en"],
    popup: "contained, no layout growth, Escape and outside click, focus restored",
    appearance: "static/flow, color, width, duration, reduced motion",
    scroll: "wheel scrolls page",
    smallScreen: "hidden below 768px",
    errors,
    captures,
  };
  await fs.writeFile(
    path.join(
      review,
      widths.length === 1
        ? `function-maps-verification-${widths[0]}-${themes.join("-")}.json`
        : "function-maps-verification.json",
    ),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  console.log(JSON.stringify(report));
} finally {
  await browser.close();
}
