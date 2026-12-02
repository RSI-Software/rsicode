// Fork-only (colleague-collab): one person's mark. Their GitHub picture when they linked a login,
// else their initials, also when the picture fails to load. GitHub serves it; nothing is stored.
import { useState } from "react";

import { cn } from "~/lib/utils";

const initialsOf = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => [...part][0]?.toUpperCase() ?? "")
    .join("");

const SIZE_CLASS = {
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
  const className = cn("shrink-0 rounded-full bg-foreground/12", SIZE_CLASS[size], props.className);
  if (src !== null && failedSrc !== src) {
    return (
      <img
        aria-hidden
        alt=""
        src={src}
        loading="lazy"
        referrerPolicy="no-referrer"
        className={cn(className, "object-cover")}
        onError={() => setFailedSrc(src)}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        className,
        "grid place-items-center font-semibold leading-none text-foreground/80",
      )}
    >
      {initialsOf(props.name)}
    </span>
  );
}
