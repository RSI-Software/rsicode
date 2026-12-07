import { FORK_MACHINE_NAME, forkIdentityApplies } from "./forkIdentity.ts";

/**
 * RSI Code's OS link scheme, so stock T3 Code keeps `t3code:` (RSI-1858).
 * The renderer origin stays `t3code://app`; parsers read `rsicode:` as the `t3code:` link it stands for.
 */
export const FORK_LINK_SCHEME = FORK_MACHINE_NAME;
const UPSTREAM_LINK_SCHEME = "t3code";
const FORK_LINK_PREFIX = new RegExp(`^${FORK_LINK_SCHEME}:`, "i");
const UPSTREAM_LINK_PREFIX = new RegExp(`^${UPSTREAM_LINK_SCHEME}:`, "i");

/** The `t3code:` form of an `rsicode:` link; `undefined` for anything else. */
export const forkUpstreamAppLink = (value: string | undefined): string | undefined =>
  value !== undefined && FORK_LINK_PREFIX.test(value) ? toUpstreamAppLink(value) : undefined;

export const toUpstreamAppLink = (value: string): string =>
  value.replace(FORK_LINK_PREFIX, `${UPSTREAM_LINK_SCHEME}:`);

const toForkAppLink = (value: string): string =>
  value.replace(UPSTREAM_LINK_PREFIX, `${FORK_LINK_SCHEME}:`);

/** Runs an upstream `t3code:` reader on an `rsicode:` link and keeps the result on `rsicode:`. */
export function viaUpstreamAppLink(
  value: string,
  read: (value: string) => string | undefined,
): string | undefined {
  const result = read(toUpstreamAppLink(value));
  return result === undefined ? undefined : toForkAppLink(result);
}

/** Points a link RSI Code asks the OS to open back at itself; dev and web links pass through. */
export function retargetForkAppLink(url: URL, version: string): void {
  if (url.protocol === `${UPSTREAM_LINK_SCHEME}:` && forkIdentityApplies(version)) {
    url.protocol = `${FORK_LINK_SCHEME}:`;
  }
}

export const appLinkSchemeForVersion = (version: string): string =>
  forkIdentityApplies(version) ? FORK_LINK_SCHEME : UPSTREAM_LINK_SCHEME;
