import { expect, it } from "vite-plus/test";

import forkDe from "./fork-translations/de.json";
import { withForkTranslations } from "./forkTranslations.fork";
import de from "./translations/de.json";

it("loads the fork catalog beside upstream's", async () => {
  const { loadTranslations } = withForkTranslations(async () => de);
  expect(await loadTranslations?.("de")).toEqual({ ...de, ...forkDe });
});
