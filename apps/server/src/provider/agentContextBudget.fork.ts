import * as Layer from "effect/Layer";
import * as Colleagues from "../collaborator/Colleagues.fork.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import { ThreadWatchServiceFork } from "../threadWatch/ThreadWatchService.fork.ts";

export const forkToolHandlerServices = [
  Layer.mock(Colleagues.ColleaguesFork)({}),
  Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
  Layer.succeed(ThreadWatchServiceFork, {} as ThreadWatchServiceFork["Service"]),
] as const;
