// Fork-only (colleague-collab): one person's mark. Their GitHub picture when they linked a login,
// else their initials, also when the picture fails to load. GitHub serves it; nothing is stored.
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { colleagueNamesAtomFork, personGitHubLoginsAtomFork } from "~/state/colleagues.fork";
import { colleagueLoginKeyFork } from "./colleaguePeople.logic.fork";

const initialsOf = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => [...part][0]?.toUpperCase() ?? "")
    .join("");

const SIZE_CLASS = {
  12: "size-3 text-[6px]",
  14: "size-3.5 text-[7px]",
  16: "size-4 text-[8px]",
  20: "size-5 text-[10px]",
  24: "size-6 text-xs",
} as const;

export function PersonAvatarFork(props: {
  readonly name: string;
  readonly githubLogin?: string | undefined;
  /** Width and height in pixels. */
  readonly size?: keyof typeof SIZE_CLASS;
  readonly className?: string;
}) {
  const size = props.size ?? 16;
  const src =
    props.githubLogin === undefined
      ? null
      : `https://github.com/${encodeURIComponent(props.githubLogin)}.png?size=${size * 2}`;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const base = cn("shrink-0 rounded-full bg-foreground/12", SIZE_CLASS[size]);
  if (src !== null && failedSrc !== src) {
    return (
      <img
        aria-hidden
        alt=""
        src={src}
        loading="lazy"
        referrerPolicy="no-referrer"
        className={cn(base, "object-cover", props.className)}
        onError={() => setFailedSrc(src)}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        base,
        "grid place-items-center font-semibold leading-none text-foreground/80",
        props.className,
      )}
    >
      {initialsOf(props.name)}
    </span>
  );
}

/** The GitHub login of whoever `environmentId` shows under a subject; "host" is its owner. */
export function usePersonGitHubLoginFork(environmentId: EnvironmentId | null) {
  const logins = useAtomValue(personGitHubLoginsAtomFork);
  return (subject: string | null | undefined) =>
    environmentId === null || subject == null
      ? undefined
      : logins.get(colleagueLoginKeyFork(environmentId, subject));
}

/** A face in a context chip's 1em icon box, as its svg icons sit; the initial inside stays small. */
export function ChipAvatarFork(props: {
  readonly name: string;
  readonly githubLogin: string | undefined;
  readonly className?: string;
}) {
  return (
    <span className={cn("flex size-[1em] shrink-0 self-center", props.className)}>
      <PersonAvatarFork
        name={props.name}
        githubLogin={props.githubLogin}
        className="size-full text-4xs"
      />
    </span>
  );
}

/**
 * A colleague machine's owner, by face, placed just before the machine's icon, which it hides:
 * nothing for a machine of mine, so its icon shows. `chip` sizes it to a context chip.
 */
export function MachineAvatarFork(props: {
  readonly environmentId: EnvironmentId;
  readonly size?: keyof typeof SIZE_CLASS;
  readonly chip?: boolean;
  readonly className?: string;
}) {
  const name = useAtomValue(colleagueNamesAtomFork).get(props.environmentId);
  const githubLogin = usePersonGitHubLoginFork(props.environmentId)("host");
  if (name === undefined) return null;
  return props.chip ? (
    <ChipAvatarFork name={name} githubLogin={githubLogin} className="[&+svg]:hidden" />
  ) : (
    <PersonAvatarFork
      name={name}
      githubLogin={githubLogin}
      size={props.size ?? 16}
      className={cn("[&+svg]:hidden", props.className)}
    />
  );
}
