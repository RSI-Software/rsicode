import { getTranslationsSnapshot } from "gt-react";
import { expect, it } from "vite-plus/test";

import forkDe from "./fork-translations/de.json";
import { initializeI18n } from "./initializeI18n";
import de from "./translations/de.json";

it("loads the fork catalog beside upstream's", async () => {
  initializeI18n();
  const [forkKey, forkValue] = Object.entries(forkDe)[0]!;
  const [key, value] = Object.entries(de)[0]!;
  const snapshot = await getTranslationsSnapshot("de");
  expect(snapshot.de).toMatchObject({ [forkKey]: forkValue, [key]: value });
});
