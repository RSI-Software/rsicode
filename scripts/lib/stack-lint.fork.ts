// RSI's stack lint: the caller copy of RSI-Software/.github actions/stack-lint/stack.oxlintrc.json.
// hyprws CI's stack-lint step fails when `rules` drift from it. Root `no-restricted-imports`
// keeps upstream's paths and adds the stack's; `baseline` exempts upstream files per rule.
const OFF_STACK_UI = "Off the app stack: use UI SDK, through @rsi/ui (docs/app-stack.md).";
const OFF_STACK_BUN = "Off the app stack: use Node APIs (docs/app-stack.md).";

const STACK_PATHS = [
  { name: "bun", message: OFF_STACK_BUN },
  { name: "bun:sqlite", message: "Off the app stack: use Quarry Postgres (docs/app-stack.md)." },
  { name: "bun:test", message: "Off the app stack: use vp test (docs/app-stack.md)." },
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
    message: "Off the app stack: use lucide-react (docs/app-stack.md).",
  },
];

// Shrink only: each entry lists files, the imports it allows, and its removal issue.
const BASELINE = [
  {
    // RSI-1435: upstream's web UI kit.
    allow: "@base-ui/react",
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
    // RSI-1436: upstream's mobile icons.
    allow: "@tabler/icons-react-native",
    files: [
      "apps/mobile/src/components/ui/AppSymbol.android.tsx",
      "apps/mobile/src/components/ui/AppSymbol.tsx",
      "apps/mobile/src/features/pull-requests/PullRequestPresentation.tsx",
      "apps/mobile/src/features/pull-requests/PullRequestTimeline.tsx",
    ],
  },
];

type RestrictedImports = [
  "error",
  { paths: Array<object>; patterns: Array<{ group: Array<string>; message: string }> },
];

const restrictedImports = (
  upstreamPaths: ReadonlyArray<object>,
  allow?: string,
): RestrictedImports => {
  // Lifts `allow` and its subpaths only; wider globs such as `@tabler/icons*` stay, negated for it.
  const kept = (name: string) => allow === undefined || !name.startsWith(allow);
  const unban = allow === undefined ? [] : [`!${allow}`, `!${allow}/**`];
  return [
    "error",
    {
      paths: [...upstreamPaths, ...STACK_PATHS.filter((path) => kept(path.name))],
      patterns: STACK_PATTERNS.map((pattern) => ({
        ...pattern,
        group: pattern.group.filter(kept),
      }))
        .filter((pattern) => pattern.group.length > 0)
        .map((pattern) => ({ ...pattern, group: [...pattern.group, ...unban] })),
    },
  ];
};

// Optional keys let the spread replace upstream's root `eslint/no-restricted-imports` (TS2783).
type StackRules = {
  "import/no-cycle"?: "error";
  "no-restricted-globals"?: ["error", { name: string; message: string }];
  "eslint/no-restricted-imports"?: RestrictedImports;
};

export const forkStackLint = (upstreamPaths: ReadonlyArray<object>) => ({
  rules: {
    "import/no-cycle": "error",
    "no-restricted-globals": ["error", { name: "Bun", message: OFF_STACK_BUN }],
    "eslint/no-restricted-imports": restrictedImports(upstreamPaths),
  } satisfies StackRules as StackRules,
  baseline: BASELINE.map(({ allow, files }) => ({
    files,
    rules: { "eslint/no-restricted-imports": restrictedImports(upstreamPaths, allow) },
  })),
});
