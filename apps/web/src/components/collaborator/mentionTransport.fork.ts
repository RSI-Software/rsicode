import { assistantCitationsToPlainText } from "@t3tools/shared/assistantCitations";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";

export function collaboratorMessageTextFork(text: string): string {
  return replaceComposerContextReferences(assistantCitationsToPlainText(text), (reference) =>
    reference.kind === "person-fork" ? reference.label : reference.source,
  );
}
