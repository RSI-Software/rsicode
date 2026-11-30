// Fork-owned: the sidebar scope combobox as the window's multi-select project
// chooser (RSI-Software/t3code-hyprws#1352). `Sidebar.tsx` keeps upstream's
// combobox and carries marked hook lines pointing here: the chooser state, its
// value and change handler, the trigger's label and icon, and the row extras.
import type { ProjectFilter } from "@t3tools/client-runtime/state/project-filter";
import { EyeOffIcon, FocusIcon, FolderIcon, FoldersIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useLayoutEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";

import { openCommandPalette } from "~/commandPaletteBus";

import {
  projectChooserState,
  projectChooserMode,
  projectFilterFromMode,
  projectFilterFromChooser,
  showOnlyProjectFilter,
  useProjectChooserHost,
  type ProjectChooserGroup,
  type ProjectChooserItem,
} from "../../projectChooser.fork";
import { ADD_PROJECT_SCOPE_ITEM_VALUE } from "../Sidebar.logic";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { useSidebar } from "../ui/sidebar";
import { Switch } from "../ui/switch";

export function useSidebarProjectChooserFork<Group extends ProjectChooserGroup>(input: {
  readonly filter: ProjectFilter;
  readonly setFilter: (filter: ProjectFilter) => void;
  readonly projectGroups: ReadonlyArray<Group>;
  /** False where the header shows no chooser: no projects yet. */
  readonly enabled: boolean;
  readonly setMenuOpen: (open: boolean) => void;
}) {
  const { filter, setFilter, projectGroups, enabled, setMenuOpen } = input;
  const state = projectChooserState(filter, projectGroups);
  const excludedValues = new Set(
    filter.mode === "exclude"
      ? state.value.map((item) => item.value).filter((value) => value !== "all")
      : [],
  );
  const unavailableValues = new Set(
    state.items.filter((item) => item.unavailable).map((item) => item.value),
  );
  const gt = useGT();
  // Upstream's combobox leads with "Add project"; its row renders from the shared value.
  const addProjectItem: ProjectChooserItem = {
    value: ADD_PROJECT_SCOPE_ITEM_VALUE,
    label: gt("Add project"),
    unavailable: false,
  };
  const onValueChange = (items: ReadonlyArray<ProjectChooserItem>) => {
    if (items.some((item) => item.value === ADD_PROJECT_SCOPE_ITEM_VALUE)) {
      setMenuOpen(false);
      openCommandPalette({ open: "add-project" });
      return;
    }
    setFilter(
      projectFilterFromChooser(
        filter,
        items.map((item) => item.value),
        projectGroups,
      ),
    );
  };
  const showOnly = (event: ReactMouseEvent<HTMLButtonElement>, group: Group) => {
    event.preventDefault();
    event.stopPropagation();
    setFilter(showOnlyProjectFilter(group));
    setMenuOpen(false);
  };
  const { isMobile, setOpen, setOpenMobile } = useSidebar();
  const openLatest = useRef(() => {});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the latest-callback ref behind the stable opener registered in the external chooser host store.
  useLayoutEffect(() => {
    openLatest.current = () => {
      // The chooser sits in the sidebar header, so a hidden sidebar shows first.
      if (isMobile) setOpenMobile(true);
      else setOpen(true);
      setMenuOpen(true);
    };
  });
  // Stable, so the registered host only changes with the filter and its label.
  const open = () => openLatest.current();
  const registered = {
    open,
    scope: state.scope,
    label: state.label,
    titleLabel: state.titleLabel,
    filter,
    setFilter,
    groups: projectGroups,
  };
  useProjectChooserHost(registered, enabled);
  return {
    ...state,
    items: [addProjectItem, ...state.items],
    excludedValues,
    unavailableValues,
    onValueChange,
    showOnly,
  };
}

/** The trigger's icon while no single project is selected: all, or several. */
export function ProjectChooserTriggerIconFork({ count }: { readonly count: number }) {
  return count > 1 ? <FoldersIcon className="size-4" /> : <FolderIcon className="size-4" />;
}

/**
 * Pushes a row's marks and actions to its right edge. The excluded mark, like the team mark,
 * sits last at rest and gives way to the actions on the highlighted row.
 */
export function ProjectChooserRowMarksFork({ excluded }: { readonly excluded: boolean }) {
  const gt = useGT();
  return (
    <>
      <span aria-hidden className="flex-1" />
      {excluded ? (
        <span className={PROJECT_CHOOSER_MARK_CLASS_FORK}>
          <EyeOffIcon aria-label={gt("Excluded")} role="img" className="size-3.5" />
        </span>
      ) : null}
    </>
  );
}

/** A rest-state mark: last in the row, in an action-sized slot, hidden while highlighted. */
export const PROJECT_CHOOSER_MARK_CLASS_FORK =
  "order-last flex size-7 shrink-0 items-center justify-center text-muted-foreground sm:size-6 pointer-fine:in-data-highlighted:hidden";

/** The All projects row's exclusion switch changes the picks' meaning without resetting them. */
export function ProjectChooserModeFork({
  filter,
  setFilter,
}: {
  readonly filter: ProjectFilter;
  readonly setFilter: (filter: ProjectFilter) => void;
}) {
  const mode = projectChooserMode(filter);
  return (
    <Label
      className="order-last shrink-0"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onFocus={(event) => event.stopPropagation()}
    >
      Exclude
      <Switch
        checked={mode === "exclude"}
        onCheckedChange={(checked) =>
          setFilter(projectFilterFromMode(filter, checked ? "exclude" : "include"))
        }
      />
    </Label>
  );
}

/** Marks a selected entry no current project carries, e.g. while its server is offline. */
export function ProjectChooserUnavailableFork({ unavailable }: { readonly unavailable: boolean }) {
  if (!unavailable) return null;
  return <span className="ml-auto shrink-0 text-muted-foreground text-xs">Unavailable</span>;
}

/** A project row's Show only: the filter becomes this project alone. */
export function ProjectChooserShowOnlyButtonFork<Group extends ProjectChooserGroup>(props: {
  readonly project: Group;
  readonly onShowOnly: (event: ReactMouseEvent<HTMLButtonElement>, project: Group) => void;
}) {
  return (
    <Button
      size="icon-xs"
      variant="ghost-muted"
      tabIndex={-1}
      aria-hidden="true"
      title={`Show only ${props.project.displayName}`}
      className="pointer-fine:hidden pointer-fine:in-data-highlighted:flex"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => props.onShowOnly(event, props.project)}
    >
      <FocusIcon className="size-3.5" />
    </Button>
  );
}
