// Fork-only (colleague-collab): the optional GitHub account colleagues see as this owner's picture.
// Only the login this server's `gh` is signed in to can be linked, and only by the owner.
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { GitHubLoginFork } from "@t3tools/contracts/collaborator.fork";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { sourceControlEnvironment } from "~/state/sourceControl";
import { SettingsRow } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { signedInGitHubLoginFork } from "./githubAccount.logic.fork";
import { PersonAvatarFork } from "./PersonAvatar.fork";

const isLogin = Schema.is(GitHubLoginFork);

export function GitHubAccountRowFork(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  // The name colleagues see, whose initials stand in until a picture loads.
  const chosenName = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.displayNameFork,
  );
  const fallbackName = useServerConfigs().get(props.environmentId)?.displayNameDefaultFork;
  const name = chosenName || fallbackName || "";
  const canEdit = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const saved = useEnvironmentSettings(props.environmentId, (settings) => settings.githubLoginFork);
  const linked = saved !== undefined && isLogin(saved) ? saved : undefined;
  const updateSettings = useUpdateEnvironmentSettings(props.environmentId);
  const discovery = useEnvironmentQuery(
    canEdit && linked === undefined
      ? sourceControlEnvironment.discovery({ environmentId: props.environmentId, input: {} })
      : null,
    useMessages(),
  );
  const offered = linked === undefined ? signedInGitHubLoginFork(discovery.data) : null;
  return (
    <SettingsRow
      title={gt`GitHub account`}
      description={gt`Optional. Colleagues see its picture beside your name.`}
      control={
        <div className="flex items-center gap-2 text-sm">
          <PersonAvatarFork name={name} githubLogin={linked} size={24} />
          {linked !== undefined ? (
            <>
              <span>{linked}</span>
              <Button
                size="xs"
                variant="outline"
                disabled={!canEdit}
                onClick={() => updateSettings({ githubLoginFork: "" })}
              >
                {gt`Unlink`}
              </Button>
            </>
          ) : offered !== null ? (
            <>
              <span className="text-muted-foreground">
                {gt`Signed in to GitHub as ${{ login: offered }}.`}
              </span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => updateSettings({ githubLoginFork: offered })}
              >
                {gt`Use this account`}
              </Button>
            </>
          ) : discovery.isSuccess ? (
            <span className="text-muted-foreground">{gt`Sign in to GitHub with gh first.`}</span>
          ) : null}
        </div>
      }
    />
  );
}
