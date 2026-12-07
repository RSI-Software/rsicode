import { describe, expect, it } from "vite-plus/test";

import { buildPairingAppLink, readPairingAppLink } from "./remote.ts";

describe("RSI Code pairing links", () => {
  it("reads rsicode and t3code pairing links alike", () => {
    const pairingUrl = "https://remote.example.com/pair#token=pairing-token";
    const appLink = buildPairingAppLink(pairingUrl);

    expect(appLink.startsWith("t3code://pair?")).toBe(true);
    expect(readPairingAppLink(appLink)).toBe(pairingUrl);
    expect(readPairingAppLink(appLink.replace("t3code:", "rsicode:"))).toBe(pairingUrl);
    expect(readPairingAppLink(appLink.replace("t3code:", "RSICODE:"))).toBe(pairingUrl);
  });
});
