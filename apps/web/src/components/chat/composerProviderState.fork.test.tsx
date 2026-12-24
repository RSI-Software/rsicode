import { describe, expect, it } from "vite-plus/test";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderOptionDescriptor, ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { getComposerProviderState } from "./composerProviderState";
import { DraftId } from "../../composerDraftStore";
import { nonDefaultAgentLabel } from "./agentTriggerSuffix.fork";
// Everything in composerProviderState is now data-driven by the model's
// optionDescriptors, so these tests use a single synthetic provider/model and
// vary only the descriptor shape per scenario.
const PROVIDER: ProviderDriverKind = ProviderDriverKind.make("codex");
const OPENCODE_PROVIDER: ProviderDriverKind = ProviderDriverKind.make("opencode");
const MODEL = "test-model";
function selectDescriptor(
  id: string,
  options: ReadonlyArray<{
    id: string;
    label: string;
    isDefault?: boolean;
  }>,
  promptInjectedValues?: ReadonlyArray<string>,
): Extract<
  ProviderOptionDescriptor,
  {
    type: "select";
  }
> {
  const defaultId = options.find((option) => option.isDefault)?.id;
  return {
    id,
    label: id,
    type: "select",
    options: [...options],
    ...(defaultId ? { currentValue: defaultId } : {}),
    ...(promptInjectedValues && promptInjectedValues.length > 0
      ? { promptInjectedValues: [...promptInjectedValues] }
      : {}),
  };
}
function modelWith(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
): ReadonlyArray<ServerProviderModel> {
  return [
    { slug: MODEL, name: MODEL, isCustom: false, capabilities: { optionDescriptors: descriptors } },
  ];
}
function selections(
  ...entries: Array<[string, string | boolean]>
): ReadonlyArray<ProviderOptionSelection> {
  return entries.map(([id, value]) => ({ id, value }));
}
describe("getComposerProviderState plan agent", () => {
  it("drops the plan agent from dispatch unless it is included", () => {
    const input = {
      model: MODEL,
      models: modelWith([
        selectDescriptor("agent", [
          { id: "build", label: "Build", isDefault: true },
          { id: "plan", label: "Plan" },
        ]),
      ]),
      modelOptions: selections(["agent", "plan"]),
    };
    const state = getComposerProviderState({ ...input, provider: OPENCODE_PROVIDER });
    expect(state.modelOptionsForDispatch).toEqual(selections(["agent", "build"]));
    expect(
      getComposerProviderState({
        ...input,
        provider: PROVIDER,
        models: modelWith([
          {
            ...selectDescriptor("agent", [
              { id: "default", label: "Default", isDefault: true },
              { id: "plan", label: "Plan" },
            ]),
            customAgentFork: true,
          },
        ]),
      }).modelOptionsForDispatch,
    ).toEqual(selections(["agent", "plan"]));
  });
  it("drops the OpenCode agent descriptor entirely when plan is the only option", () => {
    const state = getComposerProviderState({
      provider: OPENCODE_PROVIDER,
      model: MODEL,
      models: modelWith([
        selectDescriptor("agent", [{ id: "plan", label: "Plan", isDefault: true }]),
      ]),
      modelOptions: selections(["agent", "plan"]),
    });
    expect(state).toEqual({
      provider: OPENCODE_PROVIDER,
      promptEffort: null,
      modelOptionsForDispatch: undefined,
    });
  });
});

const INSTANCE = ProviderInstanceId.make("codex");
it.each([
  { agent: "default", reported: null, label: null },
  { agent: "fable", reported: null, label: "fable" },
  { agent: null, reported: null, label: null },
  { agent: undefined, reported: "fable", label: "fable" },
  { agent: "default", reported: "fable", label: null },
])("names only a non-default agent on the trigger (%o)", ({ agent, reported, label }) => {
  const models = modelWith(
    agent === null
      ? []
      : [
          selectDescriptor("agent", [
            { id: "default", label: "Default", isDefault: true },
            { id: "fable", label: "fable" },
          ]),
        ],
  );
  expect(
    nonDefaultAgentLabel({
      provider: PROVIDER,
      instanceId: INSTANCE,
      draftId: DraftId.make("draft-agent-trigger"),
      model: MODEL,
      models,
      modelOptions: agent ? selections(["agent", agent]) : [],
      reportedModelSelection: reported
        ? { instanceId: INSTANCE, model: MODEL, options: selections(["agent", reported]) }
        : null,
      promptUltrathink: "none",
      onPromptEdit: () => {},
    }),
  ).toBe(label);
});
