import { useGT } from "gt-react";
import { GuestPictureFork } from "../collaborator/CollaboratorAuthor.fork"; // fork-hook: colleague-collab/person-pictures-import
import { useColleagueMessageNameFork } from "../collaborator/CollaboratorAuthor.fork"; // fork-hook: colleague-collab/colleague-not-guest-import

/** Bubble classes for a guest's message. A pending one has a dashed edge and no fill. */
export function guestBubbleClassName(pending: boolean): string {
  return pending
    ? "border border-dashed border-guest/50 bg-transparent"
    : "bg-guest-surface [--code-block-backdrop:var(--guest-surface)]";
}

/** The guest's name above their message, where "Sent by T3 Code" sits for server messages. */
export function GuestMessageName({ name }: { readonly name: string }) {
  const gt = useGT();
  const colleagueNameFork = useColleagueMessageNameFork(name); // fork-hook: colleague-collab/colleague-not-guest
  if (colleagueNameFork) return colleagueNameFork; // fork-hook: colleague-collab/colleague-not-guest-return
  return (
    // Keep the absolute sr-only label inside the timeline so it cannot extend the chat column.
    <p className="relative me-1 text-2xs text-guest-foreground">
      {/* fork-hook: colleague-collab/person-pictures */}
      <GuestPictureFork name={name} />
      {/* fork-hook-end */}
      {name}
      <span className="sr-only">
        {" "}
        {gt({ context: "marks the sender of a message as a guest" })`(guest)`}
      </span>
    </p>
  );
}
