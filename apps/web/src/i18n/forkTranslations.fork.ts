import { DEFAULT_LOCALE } from "./locales";

type LoadTranslations = (locale: string) => Promise<unknown>;

// Fork copy keeps its keys in `fork-translations/`, so upstream's catalogs stay untouched;
// `vp run fork:i18n` keeps them in step with the source. Optional: the spread overrides upstream's.
export function withForkTranslations(loadTranslations: LoadTranslations): {
  loadTranslations?: LoadTranslations;
} {
  return {
    loadTranslations: async (locale) => {
      if (locale === DEFAULT_LOCALE) return loadTranslations(locale);
      const [upstream, fork]: [unknown, { default: object }] = await Promise.all([
        loadTranslations(locale),
        import(`./fork-translations/${locale}.json`),
      ]);
      return { ...(upstream as object), ...fork.default };
    },
  };
}
