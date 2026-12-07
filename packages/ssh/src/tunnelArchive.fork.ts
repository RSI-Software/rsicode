import { FORK_MACHINE_NAME, forkIdentityApplies } from "@t3tools/shared/forkIdentity";

const systemExecutable = 'T3_SYSTEM_EXECUTABLE="$(command -v t3 2>/dev/null || true)"';
const forkSystemExecutable = `T3_SYSTEM_COMMAND=t3
if [ "$(uname -s)" = Linux ]; then T3_SYSTEM_COMMAND=${FORK_MACHINE_NAME}; fi
T3_SYSTEM_EXECUTABLE="$(command -v "$T3_SYSTEM_COMMAND" 2>/dev/null || true)"`;

const downloadArchive = '  t3_fetch "$T3_RELEASE_BASE_URL/v$T3_ARCHIVE_VERSION/$T3_ARCHIVE"';
const selectForkArchive = `  fork_archive="${FORK_MACHINE_NAME}-$T3_ARCHIVE_VERSION-$T3_PLATFORM_KEY.tar.gz"
  if [ "${"$"}{T3_PLATFORM_KEY#linux-}" != "$T3_PLATFORM_KEY" ] && awk -v name="$fork_archive" '$2 == name || $2 == "*" name { found=1 } END { exit !found }' "$T3_STAGING/SHA256SUMS"; then
    T3_ARCHIVE="$fork_archive"
  fi
`;

export function forkSshArchiveTemplate(template: string, version: string): string {
  if (!forkIdentityApplies(version)) return template;
  return template
    .replace(systemExecutable, () => forkSystemExecutable)
    .replace('"t3 v$T3_ARCHIVE_VERSION"', '"$T3_SYSTEM_COMMAND v$T3_ARCHIVE_VERSION"')
    .replace(downloadArchive, () => selectForkArchive + downloadArchive);
}
