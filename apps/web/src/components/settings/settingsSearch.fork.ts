import { msg } from "gt-react";

// Fork seam (colleague-collab): the Colleagues section of Sharing & access, spread
// into upstream's `SETTINGS_SEARCH_ITEMS` through one marked hook. Typed
// structurally (`as const`) so this module stays import-cycle-free.
export const colleaguesSearchItemsFork = [
  {
    id: "colleagues",
    title: msg("Colleagues"),
    to: "/settings/access",
    searchTerms: [msg("saved colleagues people shared threads remove collaborator display name")],
  },
] as const;
