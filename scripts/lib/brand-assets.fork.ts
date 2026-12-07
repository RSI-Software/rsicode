import type { BRAND_ASSET_PATHS } from "./brand-assets.ts";

// Fork: RSI Code icons replace the T3 mark in production and nightly desktop and web builds.
// Development and the macOS/iOS Icon Composer projects stay upstream's.
// The 16 and 32 px files and the .ico frames up to 32 px are hand-drawn pixel art.
const rsiCodeBrandAssetPaths = (channel: "prod" | "nightly") => ({
  iconPng: `assets/rsi/${channel}/icon-1024.png`,
  windowsIconIco: `assets/rsi/${channel}/windows.ico`,
  webFaviconIco: `assets/rsi/${channel}/favicon.ico`,
  webFavicon16Png: `assets/rsi/${channel}/icon-16.png`,
  webFavicon32Png: `assets/rsi/${channel}/icon-32.png`,
  webAppleTouchIconPng: `assets/rsi/${channel}/icon-180.png`,
  webIcon192Png: `assets/rsi/${channel}/icon-192.png`,
  webIcon512Png: `assets/rsi/${channel}/icon-512.png`,
});

const production = rsiCodeBrandAssetPaths("prod");
const nightly = rsiCodeBrandAssetPaths("nightly");

export const FORK_BRAND_ASSET_PATHS = {
  productionMacIconPng: production.iconPng,
  productionLinuxIconPng: production.iconPng,
  productionWindowsIconIco: production.windowsIconIco,
  productionWebFaviconIco: production.webFaviconIco,
  productionWebFavicon16Png: production.webFavicon16Png,
  productionWebFavicon32Png: production.webFavicon32Png,
  productionWebAppleTouchIconPng: production.webAppleTouchIconPng,
  productionWebIcon192Png: production.webIcon192Png,
  productionWebIcon512Png: production.webIcon512Png,

  nightlyMacIconPng: nightly.iconPng,
  nightlyLinuxIconPng: nightly.iconPng,
  nightlyWindowsIconIco: nightly.windowsIconIco,
  nightlyWebFaviconIco: nightly.webFaviconIco,
  nightlyWebFavicon16Png: nightly.webFavicon16Png,
  nightlyWebFavicon32Png: nightly.webFavicon32Png,
  nightlyWebAppleTouchIconPng: nightly.webAppleTouchIconPng,
  nightlyWebIcon192Png: nightly.webIcon192Png,
  nightlyWebIcon512Png: nightly.webIcon512Png,
} satisfies Partial<Record<keyof typeof BRAND_ASSET_PATHS, string>>;
