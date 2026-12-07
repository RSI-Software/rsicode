import { FORK_MACHINE_NAME } from "@t3tools/shared/forkIdentity";

const downloadArchive = '  t3_fetch "$T3_RELEASE_BASE_URL/v$T3_ARCHIVE_VERSION/$T3_ARCHIVE"';
const selectForkArchive = `  fork_archive="${FORK_MACHINE_NAME}-$T3_ARCHIVE_VERSION-$T3_PLATFORM_KEY.tar.gz"
  if awk -v name="$fork_archive" '$2 == name || $2 == "*" name { found=1 } END { exit !found }' "$T3_STAGING/SHA256SUMS"; then
    T3_ARCHIVE="$fork_archive"
  fi
`;

export function forkSshArchiveTemplate(template: string): string | undefined {
  if (template.includes(selectForkArchive) || !template.includes(downloadArchive)) return undefined;
  return template.replace(downloadArchive, () => selectForkArchive + downloadArchive);
}
