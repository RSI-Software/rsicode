import type { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";

interface LoadedProviderLike {
  readonly kind: SourceControlProviderKind;
  readonly getChangeRequestChecks?: unknown;
}

/**
 * Providers that define `changeRequestEvents` (GitHub) can still return `Stream.empty`
 * when event streams are unavailable (e.g. no GitHub App sign-in or refused preview).
 * Let `PullRequestWatchReactor` poll checks whenever no event feed fiber is active.
 */
export const pollsChecksOverrideFork = (registry: {
  readonly loaded: () => ReadonlyArray<LoadedProviderLike>;
}): { readonly pollsChecks?: (kind: SourceControlProviderKind) => boolean } => ({
  pollsChecks: (kind: SourceControlProviderKind) =>
    registry.loaded().some((api) => api.kind === kind && api.getChangeRequestChecks !== undefined),
});
