# Fork showreel: story

The fork's features in close-up, in the website's **glass, colour and light**, then the **sync chapter**.
1920×1080, 30 fps, **115.0 s**; build and render steps live in `README.md`.

## Shape

| Film s | Section | Pace | Glass |
| --- | --- | --- | --- |
| 0–8 | hero-intro | kit | none (3D monitor) |
| 8–11 | tc-ls: `ls ~/fork` | website tube | none (3D monitor) |
| 11–17 | overview: 4 chapters | quick | 0.3, pink |
| 17–18.5 | op1: `cd colleagues` | typed | 0.35, magenta; hit 1 at cut |
| 18.5–48.5 | colleagues: 6 features, 9 scenes | calm | 0.2, magenta |
| 48.5–50 | op2: `cd tools` | typed | 0.35, blue; hit 1 at cut |
| 50–68 | tools: 6 x (typed line + close-up) | quick-fire | lines 0.35, shots 0.2, blue |
| 68–71 | op3: `cd sync`, `git rebase upstream` | typed | 0.35, magenta; hit 1 at cut |
| 71–100 | sync: fork-sync, 6 screens | calm | 0.25, magenta; hit 1 at cut, 0.55 per screen |
| 100–108 | next: 4 typed roadmap cards | quick-fire | 0.35, pink; hit 1 at cut |
| 108–111.6 | monitor-close | kit | none (3D monitor) |
| 111.6–115 | end card | | none |

- Hits decay in **0.18–0.3 s**
- `typedCard` in `build.mjs` makes **every typed card**

## Sync, screen by screen

| Film s | Screen | Shows |
| --- | --- | --- |
| 71.0 | calendar | 558+ nightlies, 25 stables, 111+ bases |
| 76.5 | catching up | tags behind per day; 0–1 since 30 Nov |
| 82.0 | PRs to trunk | 164 in 30 days; 1,045 since 23 Aug |
| 86.5 | replay | 81 commits hop 6 tags, 5 to 7 Dec |
| 92.5 | lag | 2.5 h median, 24 tags |
| 95.5 | stock app | stock app connects; CI chips |

The **calendar counters** read `#fs-data` in `fork-sync.html`; `hist.src` records their sources.

- PR counts and weekly bars: **trunk only**
- Peaks say **"up to"**: no record on those days

## VO

Each line **states a fact**.

| Id | Film s | Line |
| --- | --- | --- |
| i1 | 5.25 | This is our fork of T3 Code. |
| vo1 | 18.75 | Share a thread with a colleague. |
| s0 | 71.3 | Since August: over 550 nightlies and 25 stables. |
| s1 | 82.2 | Over 160 PRs a month, on top of upstream. |
| s2 | 86.8 | Each upstream release, we replay our changes. |
| s3 | 92.7 | New tags land in about two and a half hours. |
| s5 | 95.8 | And your stock T3 Code app still connects. |

The catch-up screen has **no line**; the chart carries it.

## Look

- Accents: `#f900ed`, `#6aa9ff`, `#ffaedb`
- Counters, rules, rim light: **chapter accent**
- Terminal text stays **phosphor green**
- Sync: stables magenta, nightlies green
- **No CSS scanlines**; the glass draws them

### Glass

`glass.js` is Canvas UI's VHS shader in **our template**, `glass.template.js`:

- **One shared WebGL context** for all sections
- Each section **blits** to its own 2D canvas
- Chrome keeps about **16 live contexts**
- A section repaints only **within 1 s** of its window
- Rim light added through a `lit()` pass

### Pictures

| File | Frame |
| --- | --- |
| `overview.png` | `overview` at film 11.0 |
| `close.png` | `next` at film 107.95 |

**Re-snapshot** either if its section changes.

## Mix

- Vaporwave 0.75, **2.14–71.0**
- Synthwave 0.8: **drop at 71.0**, the sync cut
- Bed **×0.15** under VO, ×0.33 under Enters
- VO at **−16 LUFS** each
- Lamp sputter only on **3 sync screen cuts**
