import { FORK_MACHINE_NAME, forkIdentityApplies } from "./forkIdentity.ts";

export function forkCliArchiveFileName(version: string, platformKey: string): string | undefined {
  return platformKey.startsWith("linux-") && forkIdentityApplies(version)
    ? `${FORK_MACHINE_NAME}-${version}-${platformKey}.tar.gz`
    : undefined;
}

export function findLegacyCliArchive(checksums: ReadonlyMap<string, string>, fileName: string) {
  if (checksums.has(fileName) || !fileName.startsWith(`${FORK_MACHINE_NAME}-`)) return undefined;
  const legacyName = `t3-${fileName.slice(FORK_MACHINE_NAME.length + 1)}`;
  const expected = checksums.get(legacyName);
  return expected === undefined ? undefined : { fileName: legacyName, expected };
}
