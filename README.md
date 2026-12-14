<p align="center">
  <img alt="Atlas" src="./resources/logo/atlas/atlas-about-dark.jpg" width="220" />
</p>

<p align="center">
  A photo library for photographers: browse every folder you have,<br />
  rediscover forgotten shots, and see how each frame became a finished picture.
</p>

<p align="center">
  <a href="https://github.com/mibrzozek/Atlas/releases"><b>Download the beta</b></a>
  &nbsp;&nbsp;&nbsp;
  <a href="#install-the-beta">How to install</a>
</p>

<br />

![The gallery with tags, sources and collections in the side panel](./resources/images/readme/gallery.png)

Your camera cards, film scans, edits and exports stay in the folders you keep them in. Atlas reads
them where they are and shows them all in one place. It never moves, renames, edits or deletes a photo.

## What Atlas does

### Your whole library in one place
- **Add your folders as they are.** Nothing is imported or copied, and new photos appear on their own.
- **RAW files straight off the card**, from Canon, Nikon, Sony, Fujifilm, Olympus, Panasonic, Pentax and
  Samsung, plus DNG, next to your JPEGs, PNGs and TIFFs.
- **Tens of thousands of photos scroll smoothly**, in rows, columns or a grid, at any size.

### Find the photos you forgot
- **Shuffle** any view and old work turns up in a new order.
- **Start on your favourites**: tag them `Home` and Atlas opens on them.
- **A screensaver** drifts your photos across every monitor while you are away.
- **Frames you never exported**: every roll and shoot shows how many of its frames you exported, so the
  ones you passed over are easy to go back to.

### Organise without touching your files
- **Tags** you can nest, colour, merge and rename. Lightroom keywords come in too, also from the `.xmp`
  files beside your RAWs.
- **Collections** gather tags into one view, for a portfolio or a project.
- **Collage mode** keeps a view in the order you drag it into.
- **Right-click a tag** to see every photo and folder it is on.

### Trace a photo back to its negative
Lineage connects your originals, the film scans and camera shoots, to the edited exports in your
galleries.
- **Click a roll** to see every gallery its frames went to, and **select an export** to see the roll it
  came from.
- **Open an export beside its original**, large, without losing your place.
- **Label each source** film, digital, or a medium of your own.
- **Inspect one roll or gallery** on its own, also from a right click on a folder.

It reads the trail your editor leaves in the exported files. The wrench in Lineage shows how to keep it
when exporting from Lightroom, Photoshop, Capture One, darktable or Apple Photos.

![Lineage tracing one film roll to the five galleries its frames were exported to](./resources/images/readme/lineage.png)

### Lay out a series
- **Workspaces** are endless canvases in tabs: drop in photos, tags or whole folders.
- **Sequence a zine, a print wall or a feed**: arrange in rows, columns or a grid, cut to 1:1 or 4:5,
  crop, and add text or paper sheets.
- **Save the layout as one picture**, at full resolution.

![A workspace with a grid of images on a white sheet and the layers panel](./resources/images/readme/workspace.png)

### Turn a series into a video
- **Make a Reel, a Story or a slideshow** from a workspace: the camera glides between the views you set.
- **Cut to music**: add a song and the cuts snap to its beats.
- **Add titles, captions and a moving background**, then save an MP4 for a phone or at full size.

### Also
- **Export** chosen or tagged photos to a folder, never over a file that is already there.
- **Create folders** for a new shoot, numbered or dated.
- **Move over from Allusion** with your tags, saved searches and sources (see below).

<p align="center">
  <sub>
    More screenshots: <a href="./resources/images/readme/collection.png">a collection</a>,
    <a href="./resources/images/readme/collage.png">collage mode</a>,
    <a href="./resources/images/readme/tags-and-collections.png">tags and collections</a>.
    The pictures in them are generated, not photographs.
  </sub>
</p>

## Install the beta

Download the file for your computer from the newest release on the
[Releases page](https://github.com/mibrzozek/Atlas/releases). The installers are not signed yet, so the
first launch shows a warning; the steps below get past it.

**Which file?**

| Your computer | Download |
|---|---|
| Windows 10 / 11 | `Atlas-Setup-1.0.0-beta.2.exe` |
| Windows, without installing | `Atlas-Portable-1.0.0-beta.2.exe` |
| Mac with Apple silicon (M1, M2, M3, M4) | `Atlas-1.0.0-beta.2-arm64.dmg` |
| Mac with an Intel processor | `Atlas-1.0.0-beta.2-x64.dmg` |
| Linux: Ubuntu, Debian, Mint | `Atlas-1.0.0-beta.2-amd64.deb` |
| Linux: any other | `Atlas-1.0.0-beta.2-x86_64.AppImage` |

Not sure which Mac you have? Apple menu → **About This Mac**: "Chip: Apple M…" is Apple silicon,
"Processor: Intel" is Intel. The other files in the release (`.yml`, `.blockmap`, `.zip`) are for
automatic updates; you do not need them.

**Windows 10 / 11**
1. Download `Atlas-Setup-1.0.0-beta.2.exe` and open it.
2. At *"Windows protected your PC"*, click **More info → Run anyway**.
3. Choose **Only for me** and click **Install**.

No install wanted? Run `Atlas-Portable-1.0.0-beta.2.exe` from any folder.

**macOS 12+**
1. Download the `.dmg` for your Mac (see the table above).
2. Drag **Atlas** into **Applications** and open it.
3. If it says *"damaged"*, run this in Terminal, then open it again:
   ```
   xattr -cr /Applications/Atlas.app
   ```
   If it says *"cannot be opened"*, go to **System Settings → Privacy & Security → Open Anyway**.

**Linux**
- Ubuntu / Debian: in the download folder, run
  `sudo apt install ./Atlas-1.0.0-beta.2-amd64.deb`
- Other: `chmod +x Atlas-*.AppImage`, then run it. On Ubuntu 22.04+ you may need `sudo apt install libfuse2`.

**Then**
- Add your photo folders with the **+** next to **Sources**.
- Your library is stored apart from your photos (`%APPDATA%\Atlas`, `~/Library/Application Support/Atlas`
  or `~/.config/Atlas`) and is kept when you uninstall.
- Atlas checks for new betas at start-up. The 1.0.0 release will need one manual download.

## Coming from Allusion

In Allusion, make a backup (**Settings → Import/Export**), then restore it in Atlas in the same place.

## Known limits

- A RAW file without an embedded preview shows no thumbnail.
- No "date taken" sort yet.
- Built on Electron 21, which no longer gets security updates: open only your own files.

## Run from source

Needs [Node.js](https://nodejs.org/en/download/) 20 and [Yarn](https://classic.yarnpkg.com/) 1.

```
git clone https://github.com/mibrzozek/Atlas.git
cd Atlas
yarn install
yarn dev     # build and rebuild on change
yarn start   # in a second terminal
```

`yarn test` runs the tests, `yarn package` builds an installer into `/dist`. [`CLAUDE.md`](./CLAUDE.md) is
the guide to the code.

## Credits and licence

Atlas is a fork of [Allusion](https://github.com/allusion-app/Allusion) by the
[Allusion team](https://allusion-app.github.io/), and like it is free software under GPL-3.0. See
[`LICENSE`](./LICENSE).
