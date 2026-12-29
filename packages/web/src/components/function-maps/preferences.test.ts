import { expect, test } from "vitest";
import { DEFAULT_MAP_PREFERENCES, parseMapPreferences } from "./preferences";

test("keeps connection styles from older accounts without restoring page visibility rules", () => {
  const appearance = { ...DEFAULT_MAP_PREFERENCES.appearance, flow: true, lineWidth: 3 };
  const saved = JSON.stringify({
    appearance,
    dual: { mode: "fixed", fixed: "diagram" },
    single: { mode: "memory", fixed: "collapsed" },
    pages: { D02: { last: "diagram" } },
  });
  expect(parseMapPreferences(saved)).toEqual({ appearance });
});

test.each([null, "{invalid", '{"appearance":{"lineWidth":0}}'])(
  "falls back to default connection styles for %s",
  (saved) => {
    expect(parseMapPreferences(saved)).toEqual(DEFAULT_MAP_PREFERENCES);
  },
);
