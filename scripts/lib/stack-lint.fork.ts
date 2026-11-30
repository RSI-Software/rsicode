// RSI's stack lint: the caller copy of RSI-Software/.github actions/stack-lint/stack.oxlintrc.json.
// hyprws CI's stack-lint step fails when root `rules` drift from it. Oxlint merges every options
// object of `no-restricted-imports`, so each upstream config appends `options` after its own.
const STACK_DOC = "https://github.com/RSI-Software/rsi/blob/main/docs/app-stack.md";
const OFF_STACK_UI = `Off the app stack: use the UI primitives in apps/web/src/components/ui (${STACK_DOC}).`;
const OFF_STACK_BUN = `Off the app stack: use Node APIs (${STACK_DOC}).`;
const OFF_STACK_ICONS = `Off the app stack: use lucide-react (${STACK_DOC}).`;
// Shared forge code bans every UI import, lucide-react included.
const FORGE_SHARED_UI = `Off the app stack, and shared forge definitions stay UI-free: put UI in the forge's src/client/ (${STACK_DOC}).`;

const STACK_PATHS = [
  { name: "bun", message: OFF_STACK_BUN },
  { name: "bun:sqlite", message: `Off the app stack: use Quarry Postgres (${STACK_DOC}).` },
  { name: "bun:test", message: `Off the app stack: use vp test (${STACK_DOC}).` },
  { name: "@base-ui/react", message: OFF_STACK_UI },
  { name: "radix-ui", message: OFF_STACK_UI },
];

const STACK_PATTERNS = [
  { group: ["@base-ui/react/*"], message: OFF_STACK_UI },
  { group: ["@radix-ui/*"], message: OFF_STACK_UI },
  {
    group: [
      "react-icons",
      "react-icons/**",
      "react-feather",
      "@heroicons/**",
      "@tabler/icons*",
      "@tabler/icons*/**",
      "@phosphor-icons/**",
      "@iconify/**",
      "@fortawesome/**",
      "@remixicon/**",
      "@hugeicons/**",
      "@mui/icons-material",
      "@mui/icons-material/**",
      "@ant-design/icons",
      "@ant-design/icons/**",
    ],
    message: OFF_STACK_ICONS,
  },
];

// Shrink only: each entry lists files, the one package it lifts, its removal issue, and the
// upstream options those files had before the stack: `root`, or upstream's `web` override.
const BASELINE = [
  {
    // RSI-1435: upstream's web UI kit.
    allow: "@base-ui/react",
    upstream: "root",
    files: [
      "apps/web/src/components/ui/alert-dialog.tsx",
      "apps/web/src/components/ui/autocomplete.tsx",
      "apps/web/src/components/ui/badge.tsx",
      "apps/web/src/components/ui/button.tsx",
      "apps/web/src/components/ui/checkbox.tsx",
      "apps/web/src/components/ui/collapsible.tsx",
      "apps/web/src/components/ui/combobox.tsx",
      "apps/web/src/components/ui/command.tsx",
      "apps/web/src/components/ui/dialog.tsx",
      "apps/web/src/components/ui/input.tsx",
      "apps/web/src/components/ui/label.tsx",
      "apps/web/src/components/ui/menu.tsx",
      "apps/web/src/components/ui/number-field.tsx",
      "apps/web/src/components/ui/popover.tsx",
      "apps/web/src/components/ui/preview-card.tsx",
      "apps/web/src/components/ui/radio-group.tsx",
      "apps/web/src/components/ui/scroll-area.tsx",
      "apps/web/src/components/ui/select.tsx",
      "apps/web/src/components/ui/separator.tsx",
      "apps/web/src/components/ui/sheet.tsx",
      "apps/web/src/components/ui/sidebar.tsx",
      "apps/web/src/components/ui/switch.tsx",
      "apps/web/src/components/ui/textarea.tsx",
      "apps/web/src/components/ui/toast.tsx",
      "apps/web/src/components/ui/toastHelpers.ts",
      "apps/web/src/components/ui/toggle-group.tsx",
      "apps/web/src/components/ui/toggle.tsx",
      "apps/web/src/components/ui/tooltip.tsx",
    ],
  },
  {
    // RSI-1435: upstream's web components, plus one fork twin of an upstream badge.
    allow: "@base-ui/react",
    upstream: "web",
    files: [
      "apps/web/src/components/AppRouteModal.browser.test.tsx",
      "apps/web/src/components/AppRouteModal.tsx",
      "apps/web/src/components/auth/ConnectAgentSurface.tsx",
      "apps/web/src/components/chat/ComposerBanner.tsx",
      "apps/web/src/components/chat/ComposerControl.tsx",
      "apps/web/src/components/chat/ComposerFooterControls.tsx",
      "apps/web/src/components/chat/ModelPickerSidebar.tsx",
      "apps/web/src/components/chat/ThreadDetailsControl.tsx",
      "apps/web/src/components/ContextChip.tsx",
      "apps/web/src/components/GitActionsControl.tsx",
      "apps/web/src/components/issue/IssueLinkPreview.tsx",
      "apps/web/src/components/pullRequest/PullRequestLinkPreview.tsx",
      "apps/web/src/components/settings/AddProviderInstanceDialog.tsx",
      "apps/web/src/components/threadArtifacts/ThreadArtifactBadge.fork.tsx",
      "apps/web/src/components/ThreadStatusIndicators.tsx",
      "apps/web/src/components/usage/UsageLimitsPooled.tsx",
      "apps/web/src/components/usage/UsagePage.tsx",
    ],
  },
  {
    // RSI-1436: upstream's mobile icons.
    allow: "@tabler/icons-react-native",
    upstream: "root",
    files: [
      "apps/mobile/src/components/ui/AppSymbol.android.tsx",
      "apps/mobile/src/components/ui/AppSymbol.tsx",
      "apps/mobile/src/features/pull-requests/PullRequestPresentation.tsx",
      "apps/mobile/src/features/pull-requests/PullRequestTimeline.tsx",
    ],
  },
] as const;

type Options = { paths?: ReadonlyArray<object>; patterns?: ReadonlyArray<object> };
type RestrictedImports = ["error", Options, Options];

const stackOptions = ({ allow, uiMessage }: { allow?: string; uiMessage?: string } = {}) => {
  // Lifts `allow` and its subpaths only, at the package boundary: a sibling such as
  // `@base-ui/react-x` stays banned; wider globs such as `@tabler/icons*` stay, negated for it.
  const kept = (name: string) =>
    allow === undefined || (name !== allow && !name.startsWith(`${allow}/`));
  const unban = allow === undefined ? [] : [`!${allow}`, `!${allow}/**`];
  const message = (text: string) =>
    uiMessage !== undefined && (text === OFF_STACK_UI || text === OFF_STACK_ICONS)
      ? uiMessage
      : text;
  return {
    paths: STACK_PATHS.filter((path) => kept(path.name)).map((path) => ({
      ...path,
      message: message(path.message),
    })),
    patterns: STACK_PATTERNS.map((pattern) => ({
      group: [...pattern.group.filter(kept), ...unban],
      message: message(pattern.message),
    })).filter((pattern) => pattern.group.length > unban.length),
  };
};

// Optional keys let the spread replace upstream's root `eslint/no-restricted-imports` (TS2783).
type StackRules = {
  "import/no-cycle"?: "error";
  "no-restricted-globals"?: ["error", { name: string; message: string }];
  "eslint/no-restricted-imports"?: RestrictedImports;
};

export const forkStackLint = (upstream: {
  root: Options;
  web: Options;
  pullRequestIcons: Options;
}) => ({
  rules: {
    "import/no-cycle": "error",
    "no-restricted-globals": ["error", { name: "Bun", message: OFF_STACK_BUN }],
    "eslint/no-restricted-imports": ["error", upstream.root, stackOptions()],
  } satisfies StackRules as StackRules,
  // Upstream's overrides replace the root rule; each appends one of these after its options.
  options: stackOptions(),
  forgeSharedOptions: stackOptions({ uiMessage: FORGE_SHARED_UI }),
  // Later in `overrides`, so they win: upstream's one-line pullRequestIcons.tsx rule takes no hook.
  overrides: [
    {
      files: ["apps/web/src/components/pullRequest/pullRequestIcons.tsx"],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          upstream.pullRequestIcons,
          stackOptions(),
        ] satisfies RestrictedImports,
      },
    },
    ...BASELINE.map(({ allow, upstream: scope, files }) => ({
      files: [...files],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          upstream[scope],
          stackOptions({ allow }),
        ] satisfies RestrictedImports,
      },
    })),
  ],
});
