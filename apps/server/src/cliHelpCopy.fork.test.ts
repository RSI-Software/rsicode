import { expect, it } from "@effect/vitest";

import { forkCliCopy } from "./cliHelpCopy.fork.ts";
import { serverCliIdentityForVersion } from "./cliIdentity.fork.ts";

it("a fork release's help names RSI Code and keeps upstream internals", () => {
  const fork = serverCliIdentityForVersion("0.1.15-rsi-nightly.20261207.11");
  const copy = (text: string) => forkCliCopy(text, fork);
  if (fork.command !== "rsicode") return; // Fork names are Linux-only.

  expect(copy("Run T3 Code in this terminal.")).toBe("Run RSI Code in this terminal.");
  expect(copy("Send feedback about T3 Code to the T3 team.")).toBe(
    "Send feedback about RSI Code to the T3 team.",
  );
  expect(copy("Investigate a T3 Code problem.")).toBe("Investigate an RSI Code problem.");
  expect(copy("Manage T3's headless browser.")).toBe("Manage RSI Code's headless browser.");
  expect(copy("Download a newer t3 and remove t3 from this machine.")).toBe(
    "Download a newer rsicode and remove rsicode from this machine.",
  );
  expect(copy("such as `t3 thread send`")).toBe("such as `rsicode thread send`");
  const internals = "equivalent to T3CODE_HOME; t3code://pair; npx t3@latest; .t3/userdata";
  expect(copy(internals)).toBe(internals);
  expect(forkCliCopy("Run T3 Code.", serverCliIdentityForVersion("0.1.15"))).toBe("Run T3 Code.");
});
