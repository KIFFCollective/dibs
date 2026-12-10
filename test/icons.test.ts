/** The icon the host shows for the app: declared, in both themes and within the host's limits. */
import { expect, it } from "vite-plus/test";
import { ICON_DARK, ICON_LIGHT, icons } from "../app/icons.js";
import { requirements } from "../app/tools.js";

it("declares a light and a dark icon within the host's limits", () => {
  expect(requirements.icons).toBe(icons);
  expect(icons.map((i) => i.theme)).toEqual(["light", "dark"]);
  expect(icons.length).toBeLessThanOrEqual(8);
  expect(JSON.stringify(icons).length).toBeLessThanOrEqual(32 * 1024);
  expect(icons.map((i) => atob(i.src.replace("data:image/svg+xml;base64,", "")))).toEqual([
    ICON_LIGHT,
    ICON_DARK,
  ]);
});
