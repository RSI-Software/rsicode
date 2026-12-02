// Fork-only (colleague-collab): the optional GitHub account colleagues see as this owner's picture.
// It offers the login this server's `gh` is signed in to; only the owner links it.
import { AuthSettingsWriteScope, type EnvironmentId, GitHubLoginFork } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { sourceControlEnvironment } from "~/state/sourceControl";
import { SettingsRow } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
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
  const updateSettings = useUpdateEnvironmentSettings(props.environmentId);
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? saved ?? "";
  const trimmed = value.trim().replace(/^@/, "");
  const valid = trimmed === "" || isLogin(trimmed);
  const linked = saved !== undefined && isLogin(saved) ? saved : undefined;
  const discovery = useEnvironmentQuery(
    canEdit && linked === undefined
      ? sourceControlEnvironment.discovery({ environmentId: props.environmentId, input: {} })
      : null,
    useMessages(),
  );
  const offered = linked === undefined ? signedInGitHubLoginFork(discovery.data) : null;
  const save = (login: string) => {
    setDraft(null);
    if (login !== (saved ?? "")) updateSettings({ githubLoginFork: login });
  };
  return (
    <SettingsRow
      title={gt("GitHub account")}
      description={gt("Optional. Colleagues see its picture beside your name.")}
      control={
        <div className="flex items-center gap-2">
          <PersonAvatarFork name={name} githubLogin={linked} size={24} />
          <Input
            className="w-48"
            aria-label={gt("GitHub account")}
            placeholder={gt("GitHub username")}
            disabled={!canEdit}
            aria-invalid={!valid}
            value={value}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onBlur={() => {
              if (draft !== null && valid) save(trimmed);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
          />
        </div>
      }
    >
      {offered !== null && trimmed === "" ? (
        <div className="flex flex-wrap items-center gap-2 pt-2 text-muted-foreground text-xs">
          <span>{gt("Signed in to GitHub as {login}.", { login: offered })}</span>
          <Button size="xs" variant="outline" onClick={() => save(offered)}>
            {gt("Use this account")}
          </Button>
        </div>
      ) : null}
    </SettingsRow>
  );
}
