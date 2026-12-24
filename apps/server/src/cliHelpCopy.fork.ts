import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as CliOutput from "effect/cli/CliOutput";
import type * as HelpDoc from "effect/cli/HelpDoc";

import { serverCliIdentity } from "./cliIdentity.fork.ts";

const UPSTREAM_CLI_WORD = /(^|[\s`(])t3(?=[\s`).,]|$)/g;

/** Upstream's help copy names T3 Code; a fork release names itself, keeping `T3CODE_*` and links. */
export function forkCliCopy(text: string, identity = serverCliIdentity): string {
  if (identity.appName === "T3 Code") return text;
  return text
    .replace(/\b([Aa]) T3 Code/g, `$1n ${identity.appName}`) // "an RSI Code"
    .replaceAll("T3 Code", identity.appName)
    .replaceAll("T3's", `${identity.appName}'s`)
    .replace(UPSTREAM_CLI_WORD, `$1${identity.command}`);
}

const forkFlagDoc = (flag: HelpDoc.FlagDoc) => ({
  ...flag,
  description: Option.map(flag.description, forkCliCopy),
});

const forkHelpDoc = (doc: HelpDoc.HelpDoc): HelpDoc.HelpDoc => ({
  ...doc,
  description: forkCliCopy(doc.description),
  flags: doc.flags.map(forkFlagDoc),
  ...(doc.inheritedFlags && { inheritedFlags: doc.inheritedFlags.map(forkFlagDoc) }),
  ...(doc.args && {
    args: doc.args.map((arg) => ({
      ...arg,
      description: Option.map(arg.description, forkCliCopy),
    })),
  }),
  ...(doc.examples && {
    examples: doc.examples.map((example) => ({
      ...example,
      command: forkCliCopy(example.command),
    })),
  }),
  ...(doc.subcommands && {
    subcommands: doc.subcommands.map((group) => ({
      ...group,
      commands: Arr.map(group.commands, (command) => ({
        ...command,
        description: forkCliCopy(command.description),
        shortDescription:
          command.shortDescription === undefined
            ? undefined
            : forkCliCopy(command.shortDescription),
      })),
    })),
  }),
});

/** Every `--help` page passes through here, so upstream command files keep their own copy. */
const forkCliPresenter: CliOutput.Presenter = {
  present: (event) =>
    CliOutput.defaultPresenter.present(
      event._tag === "Version" ? event : { ...event, helpDoc: forkHelpDoc(event.helpDoc) },
    ),
};

export const provideForkCliPresenter = Effect.provideService(CliOutput.Presenter, forkCliPresenter);
