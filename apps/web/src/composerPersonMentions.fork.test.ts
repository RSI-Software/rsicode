import { expect, it } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { personMentionRecordFork } from "@t3tools/shared/personMentions.fork";
import { partializeComposerDraftStoreState, useComposerDraftStore } from "./composerDraftStore";
import { buildMessageContext } from "./lib/composerContextRecords";
import { recallComposerMessage } from "./components/chat/composerPromptHistory";

it("persists selected people across reload and recalls sent chips", () => {
  const target = scopeThreadRef(
    EnvironmentId.make("mentions-test-env"),
    ThreadId.make("mentions-test-thread"),
  );
  const person = personMentionRecordFork({
    id: "jordon",
    subject: "colleague:jordon",
    name: "Jordon",
  });
  const text = `Please check ${formatComposerContextReference(person)}`;
  const store = useComposerDraftStore.getState();
  store.setPrompt(target, text);
  store.setPersonMentionsFork(target, [person]);
  const hydrated = useComposerDraftStore.persist.getOptions().merge!(
    JSON.parse(JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState()))),
    useComposerDraftStore.getInitialState(),
  );
  const draft = hydrated.draftsByThreadKey[scopedThreadKey(target)];
  expect(draft?.personMentionsFork).toEqual([person]);
  const context = buildMessageContext({
    terminalContexts: [],
    reviewComments: [],
    previewAnnotations: [],
    personMentionsFork: draft?.personMentionsFork ?? [],
    messageText: text,
  });
  expect(context?.records).toEqual([person]);
  expect(recallComposerMessage({ text, context }).mentions.personMentionsFork).toEqual([person]);
});
