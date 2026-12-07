# Fork showreel

The **115 s video** that leads the fork's README, as a [HyperFrames](https://hyperframes.heygen.com) project.
`story.md` holds the **beats, VO, look and mix**.

```text
showreel/
├── index.html          root timeline, generated
├── compositions/       one file per section
├── assets/             fonts, pictures, VO, glass fx
│   └── fx/glass.template.js  our glass; fetch adds the shader
├── media.json          fetched files and their sha256
└── scripts/
    ├── build.mjs       writes index.html and most comps
    ├── fetch-media.mjs restores the fetched files
    └── kit/            RSI mark
```

`fork-sync`, `hero-intro`, `tc-ls` and `monitor-close` are **edited by hand**; `build.mjs` writes the rest.

## Fetch the media

Git ignores music, most sound effects, and `glass.js`:

- Pixabay sounds: their licence **bars sharing the files**
- CC0 sounds: fetched, so RSI keeps **one copy**
- `glass.js` is **Canvas UI's shader**: not ours to share

```bash
node scripts/fetch-media.mjs
```

It needs **RSI access**; outside RSI it fails.

- `rsi` signed in: the **RSI sounds library**
- `gh` on **`RSI-Software/rsi`**: website sounds, shader
- `ffmpeg`: trims two **library sounds**

Edited `glass.template.js`? Put the new `glass.js` **sha256** in `media.json`.

## Render

From this folder, with the **pinned CLI**:

```bash
export HYPERFRAMES_NO_TELEMETRY=1
node scripts/build.mjs
npx hyperframes@0.10.17 check --json
npx hyperframes@0.10.17 render --workers 1 --quality delivery -o renders/showreel.mp4
```

- The glass canvas pins **one worker**
- A render takes about **7 minutes**

## Licences

| Asset | Licence |
| --- | --- |
| Onest, VT323 | OFL, beside each font |
| `monitor.min.js` libraries | MIT, beside the bundle |
| `glass.js` VHS shader | Canvas UI's; fetched, not shipped |
| GSAP | its header |
| Kenney click and confirm | CC0 |
| Riser (Freesound whoosh) | CC0 |
| Whoosh soft | CC0 |
| Typing, key press, impact bass | Pixabay |
| Terminal synthwave | generated for RSI |
| Vaporwave, site sounds | CC0, Freesound: [credits](https://github.com/RSI-Software/rsi/blob/da8578ea22672603ad8b08871dc3a1dc158f20b1/apps/rsi-website/src/lib/sound.ts#L27-L52) |
| VO, land, pictures, beats | RSI's own |

The beats show **fictional** demo data.
