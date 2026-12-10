import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The two side edges of these hexagons are vertical.
function hexagon(centerX, centerY, halfWidth, halfHeight, halfSide) {
  const left = centerX - halfWidth;
  const right = centerX + halfWidth;
  const top = centerY - halfSide;
  const bottom = centerY + halfSide;
  return [
    [centerX, centerY - halfHeight],
    [right, top],
    [right, bottom],
    [centerX, centerY + halfHeight],
    [left, bottom],
    [left, top],
  ]
    .map(([x, y]) => `${x},${y}`)
    .join(" ");
}

function cubeIcon(desktop) {
  const color = desktop ? "#38bdf8" : "currentColor";
  const size = desktop ? 'width="1024" height="1024"' : 'aria-hidden="true"';
  const background = desktop ? '<rect width="32" height="32" rx="6" fill="#0f172a"/>' : "";
  const outline = hexagon(16, 16, 12, 13, 7);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" ${size} fill="none">
  ${background}
  <g stroke="${color}" stroke-linejoin="round">
    <polygon points="${outline}" stroke-width="1.6"/>
    <g stroke-width="1.2" opacity="0.7">
      <line x1="16" y1="3" x2="16" y2="29"/>
      <polyline points="4,9 16,15 28,9"/>
      <polyline points="4,23 16,17 28,23"/>
    </g>
  </g>
  <circle cx="16" cy="15" r="2.4" fill="${color}"/>
</svg>\n`;
}

function docsIcon() {
  const outerBlue = hexagon(32, 32, 24, 28, 14);
  const innerBlue = hexagon(32, 30.5, 15.9, 18.5, 9.2);
  const outerGreen = hexagon(32, 32, 12, 13.5, 6.6);
  const innerGreen = hexagon(32, 32, 5.7, 6.3, 3);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-labelledby="title" fill-rule="evenodd">
  <title id="title">Kuintessence</title>
  <path fill="#2563eb" d="M${outerBlue}Z M${innerBlue}Z"/>
  <path fill="#14b8a6" d="M${outerGreen}Z M${innerGreen}Z"/>
</svg>\n`;
}

export function writeBrandAssets(directory, target) {
  mkdirSync(directory, { recursive: true });
  if (target === "docs") {
    writeFileSync(join(directory, "logo.svg"), docsIcon());
  } else if (target === "desktop") {
    writeFileSync(join(directory, "icon-source.svg"), cubeIcon(true));
  } else {
    const logo = cubeIcon(false);
    writeFileSync(join(directory, "logo.svg"), logo);
    writeFileSync(join(directory, "favicon.svg"), logo);
  }
}
