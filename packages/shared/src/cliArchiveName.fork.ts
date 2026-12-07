import { FORK_MACHINE_NAME } from "./forkIdentity.ts";
import { isForkServiceVersion } from "./forkVersion.ts";

function forkCliArchiveStem(version: string, platformKey: string): string | undefined {
  return isForkServiceVersion(version)
    ? `${FORK_MACHINE_NAME}-${version}-${platformKey}`
    : undefined;
}

export function forkCliArchiveFileName(version: string, platformKey: string): string | undefined {
  const stem = forkCliArchiveStem(version, platformKey);
  return stem === undefined
    ? undefined
    : `${stem}.${platformKey.startsWith("win32") ? "zip" : "tar.gz"}`;
}

export function findLegacyCliArchive(checksums: ReadonlyMap<string, string>, fileName: string) {
  if (checksums.has(fileName) || !fileName.startsWith(`${FORK_MACHINE_NAME}-`)) return undefined;
  const legacyName = `t3-${fileName.slice(FORK_MACHINE_NAME.length + 1)}`;
  const expected = checksums.get(legacyName);
  return expected === undefined ? undefined : { fileName: legacyName, expected };
}
