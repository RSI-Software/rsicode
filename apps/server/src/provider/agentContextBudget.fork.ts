import * as Layer from "effect/Layer";
import * as CollaboratorShares from "../collaborator/CollaboratorShares.fork.ts";
import * as Colleagues from "../collaborator/Colleagues.fork.ts";
import * as ThreadGroups from "../orchestration-v2/ThreadGroupsService.fork.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";

export const forkToolHandlerServices = [
  Layer.mock(ThreadGroups.ThreadGroupsServiceFork)({}),
  Layer.mock(Colleagues.ColleaguesFork)({}),
  // Only tool listing runs here; its synchronous members make `Layer.mock` demand stubs.
  Layer.succeed(
    CollaboratorShares.CollaboratorSharesFork,
    {} as CollaboratorShares.CollaboratorSharesFork["Service"],
  ),
  Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
] as const;
