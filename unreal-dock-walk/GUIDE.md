# Walk the Docks in Unreal Engine

This folder turns the website's "Walk the Docks in 3D" into an Unreal Engine project. It only *reads* the website
files. The dock walk on the website is not changed in any way.

The Unreal project itself is large, so it lives outside the website and outside OneDrive, in a folder called
**NewBernMarinaUE** inside your Windows user folder.

## Walk around in it

1. Open File Explorer and go to `C:\Users\<your name>\NewBernMarinaUE`.
2. Double-click **NewBernMarina** (the one with the Unreal icon). The first time can take several minutes while it
   prepares the graphics. After that it is quicker.
3. When the marina appears, press the green **Play** triangle at the top.
4. Click once in the picture, then:

| Key | What it does |
|---|---|
| W A S D or arrows | Walk |
| Mouse | Look around |
| Shift | Jog |
| F | Fly, and F again to land. Space goes up, C goes down |
| ` (the key above Tab), then type `Slip B23` and Enter | Jump to a slip |
| Esc | Stop |

A game controller works too. You can't fall off the docks.

The freight train rolls onto the bridge just as you press Play, to your right as you walk down C Dock. It takes about
a minute and a half to cross, and comes back about a minute after that. It only shows
while you are playing. To change it, click *Freight Train* in the Outliner: `Speed`, `Num Cars` and `Rest Seconds`.

The engine is the *PhotoScan Train 10* model from your Content folder (the `train_loco` line in `SWAP`, see below). Keep that
folder in the project; without it the train goes back to the simple engine.

The Zurn urinal stands on A Dock at slip A30, on a small tiled panel. In the editor, click *urinal* in the Outliner to find it.

The sailboat in slip A19 is a Dufour 36 Classic with a blue dodger and bimini, called *boat_dufour_36* in the Outliner.
Her name and logo come from `Logos\moonlight-lady.png` in the Unreal project folder. Keep that file; without it a rebuild leaves the boat unnamed.

The sailboat in slip A40 is a Hunter 49, backed in with her stern to the dock, called *boat_hunter_49* in the Outliner. She is
tied to two cleats on the dock and to the pilings at the ends of the fingers. To see her, type `Slip A40` as above.

Ring-billed gulls circle over the river and the docks, stand on the boards and the pedestals, and rest on the water. They
also show only while playing. Click *Seagulls* in the Outliner to move them: `Circles` holds one point for each flying gull,
`Perches` one spot for each standing or floating gull.

## Build it again after the website's dock walk changes

Close Unreal first. Then open the Start menu, type **PowerShell**, open it, and paste these two lines one at a time:

```powershell
cd "$env:USERPROFILE\OneDrive\Documents\Marina1\unreal-dock-walk"
```

```powershell
powershell -ExecutionPolicy Bypass -File build_marina.ps1 -Reuse
```

It copies the marina out of the website code, checks it, compiles the game, grows the trees, builds the level and takes
pictures. **It rebuilds the level from scratch**, so anything you moved by hand in the "Marina" level is replaced. To keep
hand-made changes, use *File > Save Current Level As...* and work in that copy.

### A different time of day

Add `-Time` with `golden` (late sun, the normal one), `afternoon` (the light on the website) or `dusk` (dock lights on):

```powershell
powershell -ExecutionPolicy Bypass -File build_marina.ps1 -Only level -Time dusk -Reuse
```

## What you need installed

All of this is already on this computer. For another one:

- **Unreal Engine 5.9**: free. Install the *Epic Games Launcher* from unrealengine.com, sign in, choose *Unreal Engine >
  Library*, press **+**, choose 5.9 and press Install.
- **Visual Studio Community**: free, from visualstudio.microsoft.com. Tick *Desktop development with C++* and
  *Game development with C++*.
- **Python**: free, from python.org. Tick *Add to PATH*.
- A strong graphics card (this was built on an RTX 5080 laptop). The marina project takes about 3 GB. Unreal itself is
  much larger, and the launcher shows how much space it needs before installing.

## Making it look even better, in the order that matters most

1. **Boats.** This is the biggest improvement left. The boats are simple shapes made for a web page. In Unreal, open
   *Window > Fab*, sign in, and search for "sailboat", "motor yacht" and "center console". Check the price and license,
   then *Add to Project*. To put one in the marina:
   - In the Content Browser, right-click the new boat and choose *Copy Reference*.
   - Open `unreal\setup_marina.py` in Notepad and find `SWAP` near the top. The examples there show the pattern. Paste
     the reference and remove the `#` from that line.
   - Close Unreal and run `powershell -ExecutionPolicy Bypass -File build_marina.ps1 -Only level -Reuse`. Every boat of that kind is replaced and sized to fit its slip. If it
     points sideways, change `turn` to 90, 180 or 270.
   - The boat kinds are listed in the Outliner under *Marina > Boats*. Start with the `motor_36ft` and `sail` ones, since
     there are more of those.
2. **Water.** Open *Content > Marina > Materials > M_River*. `Chop` is how rough it is, `Scatter` and `Absorb` set the
   water color, and the `Drift` numbers set how fast ripples move.
3. **Wood and concrete.** Every deck board is a separate piece showing its own part of a photographed plank. In
   *M_DeckBoards*, `Tint` makes the wood lighter or darker and `Damp` makes it look wet. Free high-detail scans of wood
   and concrete are on Fab under *Megascans*.
4. **Downtown New Bern.** The buildings are the right size and in the right place, with drawn windows on photographed
   brick. For a real likeness, the ones to model properly are the DoubleTree hotel, the condos and the steeples, because
   you see those from the docks. A cheaper trick is to place large photos of the real skyline behind the front row.
5. **People.** The strolling people from the website are not in this version. Fab has walking-people packs.
6. **Light.** Click *Sun* in the Outliner and rotate it. The sky, water and shadows all follow.

## Making something to share

- **The fly-through video**: these four commands film it again after the marina changes. Close Unreal first.

  ```powershell
  powershell -ExecutionPolicy Bypass -File build_marina.ps1 -Only film
  powershell -ExecutionPolicy Bypass -File build_marina.ps1 -Only level -Time dusk -Reuse
  powershell -ExecutionPolicy Bypass -File build_marina.ps1 -Only film -Time dusk
  powershell -ExecutionPolicy Bypass -File build_marina.ps1 -Only video
  ```

  Then run `-Only level -Reuse` to go back to the normal late sun. The videos land in `NewBernMarinaUE\Film`:
  `marina-flythrough.mp4` is the best quality, and `marina-flythrough-web.mp4` is the small one for a web page. The
  camera path is in `tools\film_route.py`; add `-Draft` to `-Only film` for a quick look at a new path. The joining step
  needs the free program *ffmpeg*, which is already on this computer. It has no sound.
- **Pictures**: `-Only shots` photographs twelve viewpoints into `NewBernMarinaUE\Pictures`. Move the cameras under
  *Marina > Cameras* to choose your own.
- **A program people can download**: *Platforms > Windows > Package Project*. It will be several gigabytes and needs a
  gaming-class PC, so it suits a kiosk or the office better than website visitors.

Please don't add the Unreal project, videos or models to the website folder. Everything in that folder is public.

## What's in this folder

| File | What it is |
|---|---|
| `build_marina.ps1` | Does everything, in order |
| `tools\export_dock_walk.py`, `tools\capture.js` | Copy the marina out of the website's dock walk |
| `tools\lighthouse.js` | The Lighthouse power pedestal, modelled from the maker's photos and dimensions |
| `tools\urinal.js` | The Zurn wall urinal at slip A30, modelled from the catalog photo and sizes |
| `tools\dufour36.js` | The Dufour 36 Classic in slip A19, modelled from its specifications and photos. `BLUE` near the top is the canvas color |
| `tools\hunter49.js` | The Hunter 49 in slip A40, modelled from her specifications and photos. `NAVY` near the top is the canvas color; the lettering is in `hunterMarks` near the end |
| `tools\boatkit.js` | Shaping tools the two sailboats share |
| `tools\logos.py` | Cleans up the boat's logo for the hull and the stern |
| `tools\gull.js` | The ring-billed gull, built feather by feather, flying and standing |
| `tools\film_route.py`, `tools\film_video.py` | Plan the video's camera path, the train's timing and the gulls that fly along, and join the frames into a video |
| `tools\check_export.py` | Loads every exported file and checks sizes and shapes |
| `unreal\grow_trees.py` | Grows a realistic tree using Unreal's own plant tool |
| `unreal\setup_marina.py` | Builds the level: materials, water, sky, lights, boats, cameras |
| `project\` | The small walking game: visitor, freight train, seagulls, on-screen text |

If the website's dock walk code changes a lot, the export may stop and say which line it can't find. That is on
purpose, so it never exports something wrong without telling you. Ask Claude to update `HOOKS` in
`export_dock_walk.py`.
