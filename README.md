# StageTrellis

StageTrellis controls ATEM switchers, cameras, audio and show cues. You can rehearse with the virtual switcher before connecting any equipment.

[Download the Windows and Apple Silicon betas](https://github.com/microwave32/StageTrellis/releases/tag/v0.8.1-beta) · [Hardware rehearsal checklist](HARDWARE-REHEARSAL.md)

![StageTrellis operator workspace with simulated sources](guide/desk.png)

Use the release downloads for the desktop apps and offline operator guide. Both desktop launchers are unsigned. The Windows package has been tested on Windows. Native Mac testing is still pending.

## Closing and recovering the desktop

When StageTrellis detects an active ATEM stream, recording, transition or macro, closing the main window or using system Quit asks for confirmation on Windows and Mac. **Keep open** is the default. The in-app Quit button uses its own confirmation. A disconnected switcher cannot report live activity. Closing the app can interrupt cue steps and does not stop a hardware recording or stream.

If the control window crashes, choose **Reopen desk** to reconnect to the same local service. Verify the output, sound and camera positions before resuming. The app does not replay pending cue steps. On macOS, closing the last window leaves StageTrellis running. Click its Dock icon or open the launcher again to return.

## Windows desktop

The local Windows x64 installer is `release/StageTrellis Setup 0.8.1.exe`. It includes the runtime and the offline guide. You do not need Node.js for this version. This beta is unsigned and automatic updates are disabled. Verify that you trust the build source before installing. The checksum file in the same folder helps detect damaged downloads.

Open Guided setup and choose a switcher. Use the workspace selector above the sidebar to choose Multiview. For a live production, first run through [the hardware rehearsal](HARDWARE-REHEARSAL.md) off air.

## Mac Studio with Apple Silicon

Extract `StageTrellis-0.8.1-Mac-Studio-arm64.zip` with Archive Utility on an M-series Mac running macOS 13 or later. Move the entire **StageTrellis Mac Studio** folder to a writable location. Open **Start StageTrellis.command** and leave Terminal open while using the app. The included ARM64 runtime supplies Node.js. Camera and local network prompts may identify the runtime as Electron. Use Quit to end the session.

This portable beta includes an unsigned launcher and has not been run on macOS here. If macOS blocks it, keep the security settings in place. For a local test, quit the app and open **Diagnostics → Check StageTrellis.command**. The check uses temporary settings and leaves automatic switcher connection off. It checks startup, restart and recovery, then exercises the desktop controls with simulated devices. Allow a few minutes and look for “StageTrellis startup and simulated desk checks passed” in Terminal.

To build the native DMG on the Mac from source, run `npm ci` then `npm run dist:studio`. Use `npm run verify:native` for the full test and build sequence. The native package and portable folder are separate distributions.

## Run the browser version from source

1. Install a supported Node.js LTS release (minimum version 18).
2. Keep the project folder outside OneDrive so synchronization does not interfere with setup.
3. Open **Start StageTrellis.bat** on Windows or **Start StageTrellis.command** on macOS.
4. The launcher checks the installed runtime packages against the project lockfile. It downloads missing or outdated packages and checks them again before opening the browser. Keep the terminal window open while operating the switcher. Closing it stops the server.

## Start it - by typing commands (if the launcher doesn't work)

Open the folder in File Explorer, click the address bar at the top, type `cmd`, and press Enter. Then run `npm install` (first time only) and `npm start`.
On a Mac: open Terminal, type `cd ` (with a space), drag the folder into the window, press Enter, then run the same two commands.

## Desktop builds

For a fresh build on another computer, extract `StageTrellis-0.8.1-source.tar.gz` with a tool that preserves macOS executable permissions. Open the extracted directory and run `npm ci`, then `npm run verify:native`. Use a graphical desktop with Node.js, npm and OpenSSL available. This builds and exercises packages for the current operating system. Run it separately on Windows x64, macOS on each processor architecture, and Linux x64. Use a disposable test profile for installation and upgrade rehearsals.

To recreate the portable source bundle, run `python build/source-release.py` with Python 3.10 or newer. The script verifies each archived file and writes a separate SHA-256 checksum beside the archive. It excludes installed packages, release outputs and local show data.

The Electron desktop shell runs the server locally. On the matching build machine install Node.js and run `npm install`, then use `npm run dist:win` (Windows NSIS installer), `npm run dist:mac` (macOS DMG), or `npm run dist:linux` (Linux AppImage). Output goes to `release/`. Local builds have automatic updates disabled. Windows has been built and tested here. macOS and Linux still require native verification.

### Signed Windows releases

For release maintainers, `npm run release:win` builds locally into `release-signed/` and requires code signing. Configure the following environment variables on the Windows build machine.

- `STAGETRELLIS_UPDATE_URL` holds the HTTPS release directory URL with a trailing slash.
- `STAGETRELLIS_PUBLISHER` must match the signing certificate publisher.
- Supply the certificate via `CSC_LINK` and its password via `CSC_KEY_PASSWORD` through a protected build environment. Keep credentials out of project files and logs.

Increment the version before each release. Verify the publisher and signature of the application and installer with `Get-AuthenticodeSignature`. The build does not upload files. For a staged rollout, place the signed installer and block map on the configured server before publishing `latest.yml`. Rehearse the update from the previous signed version on a separate machine and verify stored shows after restart.

Signed Windows builds check after one minute and daily while idle. Open **Settings → System** to check manually, download, then confirm restart. An update never installs on ordinary quit. The app blocks download and restart while it detects active streaming, recording, transitions or macro activity. It cannot see every external output, so finish the show first.

## First-time setup

1. **Network.** Connect the ATEM Mini Pro to the same network as this computer with an Ethernet cable. Blackmagic's free ATEM Setup program shows or changes its IP address. The factory address is 192.168.10.240.
2. **Settings > Connection.** Enter the IP address. The status chip at the top turns green when connected.
3. **Multiview.** Plug a USB HDMI capture card into this computer and connect the Mini Pro's HDMI out to it. In Settings > Multiview choose the capture device, then match the resolution and frame rate to the card. Your browser will ask for camera access the first time. Choose Allow.
4. **Check the picture before switching.** In Settings > Multiview, match the Program side and input order to your feed. Verify each tile on Preview with the output off air.
5. **Second monitor.** Click Pop out on any panel and choose the monitor. In Chrome or Edge the browser asks once to allow "window management", which lets it place the window on that monitor. Allow pop-ups for this page if asked. Use the Full screen button inside the new window to fill that monitor. Save the arrangement under Settings > Layouts.

6. **Cameras (optional).** Settings > Cameras > "Add detected cameras" adds every webcam and USB camera the computer can see (the multiview capture card is left out). For each camera you can link an ATEM input (so the picture shows red/green on-air outlines and Preview / Program buttons) and choose its motor control:
   - **USB camera with built-in pan/tilt/zoom** - Chrome or Edge, cameras that support it.
   - **Network PTZ (VISCA over IP)** - enter the camera's IP address. "Sony / most brands" uses port 52381; "PTZOptics style" uses port 1259. Both are sent from the StageTrellis program to the camera, so the camera must be reachable from this computer.

7. **Multiview from your cameras (optional).** In Settings > Multiview set "Multiview source" to "Build it from my cameras", pick 1-8 input boxes, then choose which camera goes in each box. Box 1 is ATEM input 1, and so on. The Program and Preview windows show the camera linked to whatever the ATEM currently has on Program and Preview. Empty boxes stay black and say "No camera assigned". Boxes only switch inputs your ATEM really has (Mini Pro: 4 HDMI inputs, Mini Extreme: 8).

   In this mode a **virtual switcher** appears in the Switcher panel and works with no ATEM at all: click a box or a bus button, then Cut or Auto. Mix, Dip, Wipe and Push (DVE) transitions are drawn live in the Program window, and the length can be changed. Keys, macros and audio need a real ATEM, so those panels are hidden in this mode. Pop-out windows stay in sync with each other.

## Multiview in ATEM mode

Use the sidebar button beside the workspace menu to switch between full labels and compact icons. The choice stays on that device. On a phone or narrow window, choose **Panels** to open the panel grid. Press Escape to dismiss it. **Reset layout** brings back the Operator workspace and expanded labels.

During a switch, the meter in the Switcher header shows the reported transition position or the virtual transition progress. **Taking** means the switcher has reported an active transition without a position. **Black** indicates a completed fade to black. Check the actual output before taking the next source. A circle marks Program and a triangle marks Preview on the selected bus buttons and virtual input tiles.

The capture card shows the full HDMI image with the switcher's labels and meters. The Multiview workspace places transition controls below it. On a 16:9 feed, map four inputs above a status row or eight inputs across two rows. Only the mapped input tiles can switch sources. The large Program and Preview windows and the status row are display areas. For custom layouts, select **Monitor only** and use the switcher rows. Capture formats outside 16:9 automatically use Monitor only.

## Transition duration

Type any duration in milliseconds (0 to 20000, like OBS) or use a quick preset (250 ms, 500 ms, 1 s, 2 s). Zero makes Auto act as a Cut. A real ATEM works in whole frames, so the value is rounded to the nearest frame (the app tells you the exact time). The ATEM's maximum is 250 frames.

## Stills

Open **Settings > Stills > Lower-third editor** to create a title with a subtitle and accent color. Save it as a transparent still or show it directly over virtual Program. In ATEM mode, **Prepare DSK 1** replaces still slot 2, sets Media Player 1 and configures DSK 1. Keep that key off air and untied during setup. Check the result and use **Keys & Macros** to put it on air. Direct title uploads support resolutions up to 1080p.

In **Keys & Macros**, switch upstream keys on or off and adjust the fill, key source and key type while off air. Chroma controls follow the reported hardware settings. DVE offers four picture-in-picture corners.

The desktop app remembers its loopback port so saved camera presets, layouts and shortcuts stay available across launches. Ports assigned randomly by older builds may have separate browser storage.

Run `npm run verify:native` on each build host. It runs the automated suite, offline guide checks and isolated Electron rehearsal with a simulated switcher. It then builds the local installer and repeats the desktop rehearsal using the packaged files. The sequence stops on the first failure. Use a graphical session on Linux.

On macOS the check mounts the matching DMG read-only and launches its application. On Linux it runs the AppImage extraction command and launches the extracted AppRun. Both checks compare the bundled application with the build and exercise startup, restart and recovery in a temporary profile. Check Linux FUSE integration and native installation separately. Use `npm run icons` to regenerate the Windows, macOS and Linux icons.

Run `npm run test:desktop` to repeat the source rehearsal or `npm run test:desktop -- --packaged` for an existing build. The packaged check compares the archive with the project and runs the files from that archive in Electron. Test installation, launch and removal separately on a clean machine. For macOS, repeat the check on Intel and Apple Silicon to exercise both builds.

Settings > Stills: upload up to 8 pictures (JPEG or PNG; large ones are shrunk to 1920x1080) and choose which one the STILL button shows. The STILL button sits next to the inputs in the Switcher in both modes.
- Virtual switcher: the picture is shown directly, and it works with all transitions.
- ATEM: STILL selects the ATEM's Media Player 1. "Send to ATEM" in Settings > Stills tries to load the chosen picture into the ATEM's media pool (slot 1). The upload code is written against the ATEM library's real still-upload call but has not been tried on a real ATEM; if it fails, the error is shown, and you can load the still with ATEM Software Control instead.

## No ATEM found?

In ATEM mode, if nothing answers, the top bar says "No ATEM found - waiting..." and the Switcher panel explains what to check. StageTrellis retries every few seconds and connects by itself when an ATEM appears. You can still choose a transition style and length meanwhile; they are sent to the ATEM when it connects.

## Camera control

Open **Camera control > Color, exposure & focus**. USB cameras show the modes and ranges reported by the video driver. Use manual mode for temperature, focus distance or exposure time where supported. StageTrellis checks the reported values after applying changes. Network cameras use VISCA white balance, red and blue gains, exposure mode, iris and focus positions. Check the camera manual for the valid numeric positions on that model. A sent command does not confirm a physical change.

Save a look to reuse it on another camera using the same control method. Load the look, review the supported settings, then select **Apply to camera**. Show files include these looks. **Match cameras** compares the center fifth of each preview. Fill that area with the same neutral gray target under the same light, set a reference, switch cameras and choose Compare. The helper suggests exposure and tint changes without changing the image.

- Drag the joystick knob anywhere in the circle. A small push moves slowly, a full push moves fast, and the knob springs back to stop. Arrow keys also work when the joystick is selected (hold Shift for full speed).
- Hold Zoom in / Zoom out. Home returns the camera to centre.
- Releasing a control or leaving the window requests a stop. While you hold a network camera control, the browser renews the movement with the host. If the renewals stop for about one second, the host sends a stop for that movement. The host and camera must still have a working connection. Verify the camera has stopped on a separate feed before continuing.
- Speed, joystick feel (linear / gentle / precise), dead zone and inverted tilt are in Settings > Camera control.
- Presets support preview thumbnails and names. USB presets use adjustable smooth movement. Moving the joystick cancels a recall. VISCA cameras use the camera’s own slot positions and recall speed.
- On compatible ATEMs, the Switcher panel shows stream bitrate, cache use, recording time available and confirmed start/stop actions. Configure the destination and disk on the switcher first.
- Appearance: Settings > Appearance offers dark, light, high contrast and night themes. The choice applies to pop-out panels too.

## Controls

Choose Multiview, Operator, Director, Camera shader or Simple from the sidebar. Multiview places transition controls directly under the picture. In two-column layouts, drag the divider or focus it and use the arrow keys. Double-click it for the preset width. Reset layout restores Operator. Open Kiosk mode for full screen and press Escape to leave. Lock also covers pop-outs in the same browser profile.

For HDMI, open **Settings → Multiview**. Match Program window position to the feed. Choose inputs 1–4 above a status row or inputs 1–8 in two rows, numbered left to right. Only those input cells switch sources. The app cannot identify the contents of a 16:9 signal. Choose **Monitor only** for custom layouts or if unsure. Other aspect ratios automatically disable tile switching. Check every tile in Preview during rehearsal. A circle marks Program and a triangle marks Preview.

Lock cancels pending cue steps, delayed Preview restoration, mix recalls and USB preset movement in that profile. Unlocking does not resume them. Commands already sent to a device can still finish, including ATEM macros and network preset recalls. Check Program, Preview, keyers, camera positions and audio before continuing. Other operators on separate devices keep their own controls.

When a Program selection uses a transition, StageTrellis waits up to one second for the ATEM to confirm the intended Preview. A missing acknowledgement, conflicting bus change or competing switcher operation can stop Auto. Check both buses before retrying. An intervening routing command also cancels the delayed Preview step of source Undo. Coordinate with other operators because an external control can still change the switcher after the last check.

In Scenes, save the current Program, Preview and transition along with an optional camera preset, prepared DSK 1 or virtual title, and saved mix. Network cameras use a configurable delay because VISCA recall does not confirm arrival. USB cameras finish their move before the take. Open Rundown to add scenes or individual inputs. Next advances when Program confirms the change. Undo last cue restores the previous switcher state and any captured USB position, title and mix. It cannot reverse a network camera move.

On classic mixers that report a monitor bus, Solo changes only the monitor selection. Mute remembers audio-follow-video while the channel is displayed.

- Click a multiview input: sends it to Preview (or straight to Program, set in Settings > Switcher).
- Open **Keys** or press **?** to see, change or print the active bindings. New profiles use 1–9 for Preview, Shift+1–9 for Program, Space for Auto and Enter for Cut. Existing profiles keep their assignments, including the original Space for Cut and Enter for Auto. Press **Swap Cut and Auto** to exchange those bindings. Numbered shortcuts only target that exact input. Missing inputs are skipped. When a button has keyboard focus, Enter and Space activate it.
- The service countdown is in the top bar; it keeps running across page reloads.
- Audio faders: double-click to return to 0 dB. Mute toggles the channel off and on. Save and recall mixer profiles, rename channels, choose meter colors, and optionally assign auto-follow mixes to Program or Preview inputs in the Audio panel.
- Every settings category has "Reset this category". The footer has "Reset all settings". Saved layouts are kept in your browser and are never deleted by a reset.

## A second operator or tablet

The desktop app and `npm start` stay on this computer. For another device, run the project’s LAN launcher with `npm run start:lan` on the host. Use a private production network. The host browser on localhost keeps full control.

| Role | What the operator can do |
| --- | --- |
| `controller` | Operate the switcher, change settings, manage shows and review Health. |
| `camera` | Pan, tilt, zoom, go home and recall presets on network cameras configured by the director. Check framing on a separate video feed. |
| `guest` | See ATEM Program, Preview, input tally, master levels, key count, recording and streaming status where available. |

StageTrellis does not relay the host’s HDMI capture, USB previews or virtual switcher over the network. The guest screen needs an ATEM connection for live readings.

### Named operators over HTTPS

1. Before launching, set `STAGETRELLIS_TLS_KEY` and `STAGETRELLIS_TLS_CERT` in the host process environment to the paths of the PEM private key and certificate. Use a certificate trusted by the other devices and open the matching hostname or IP address.
2. Set `STAGETRELLIS_OPERATORS` to a list such as `alex=controller,sam=camera,jo=guest`. Each name must start with a lowercase letter and contain at most 32 lowercase letters, numbers or underscores. Names must be unique. The three role names are reserved.
3. Provide separate passwords through the launcher environment. For the example, set `STAGETRELLIS_PASSWORD_ALEX`, `STAGETRELLIS_PASSWORD_SAM` and `STAGETRELLIS_PASSWORD_JO`. Each needs at least 12 characters. Do not put passwords in project files, URLs, show names or feedback.
4. Run `npm run start:lan`. Open the HTTPS address on the second device and sign in using the lowercase name and its password. Check the role on that device before handing it over. Restart the launcher to apply account changes.

Optional shared logins use `STAGETRELLIS_CONTROLLER_PASSWORD`, `STAGETRELLIS_CAMERA_PASSWORD` or `STAGETRELLIS_GUEST_PASSWORD` with the corresponding role name for the username and the same 12 character minimum. Configuring any login disables remote access links and requires HTTPS. The HTTPS test uses OpenSSL on PATH or the copy included with Git for Windows.

### Shared links

When no accounts are configured, the LAN launcher prints a private controller link and a read-only guest link. Without the TLS files these use unencrypted HTTP. Anyone with a link has that role. The links normally change at restart. Opening a fresh link changes the role for that browser profile. Close old tabs before handing over a device, as they can retain prior displays and live updates. Use separate browser profiles for simultaneous roles and to avoid reusing cached passwords.

## Security


- Treat people and processes on the host as trusted. The local control interface can change the show without a login.
- Under **Settings > Health**, check **Signed in as** and refresh the recent control history. The latest 200 entries show successful actions with a time, role and account. Repeated camera moves and fader changes by one person are listed once every 10 seconds. The activity log notes refused sign-ins. Local desk and Shared link indicate how the operator connected. Only individual accounts distinguish two people in the same role. The local file (`audit.jsonl`) omits setting values and camera command arguments.
- Login passwords come from the launcher environment and are excluded from show files. USB camera access uses browser permissions. The supported VISCA drivers use an address and port and store no camera passwords. Keep show backups private because they can include device settings, names, media and preset images.
- Support downloads filter credentials and device identifiers. Review camera names, notes, logs and free text before sharing.
- Keep Node.js up to date and install only from the official registry. Run `npm audit` now and then.

## If something goes wrong

- "Port 3000 is already in use": StageTrellis is probably already running in another window. Close that one, or run `set PORT=3100` and then `npm start`.
- Red banner "Lost connection": the black window was closed. Start it again; the page reconnects by itself.
- Multiview says it could not open the capture device: another app may be using the card, or choose it again in Settings > Multiview.

## Tested and not tested

- Tested here: settings, command handling, server security, VISCA command bytes (over a real local UDP socket), and automated runs of the real interface in Chromium against a simulated ATEM, fake webcams and a simulated pan/tilt/zoom camera: switching, audio faders, keys, settings, resets, pop-outs, the camera wall, 2D joystick, zoom, presets and camera setup. `npm test` runs the unit tests.
- Not tested here: a real ATEM, a real capture card, a real USB PTZ camera, a real VISCA network camera, and placing windows on a real second monitor. Expect small fixes after the first run on your hardware. Camera models differ: some ignore speeds, or number presets differently.
- Classic and Fairlight mixers can stream per-channel and master stereo readings. The meters show a rolling RMS estimate, peak hold and clip warning. Fairlight split sources keep separate faders, labels and mix settings. Solo requires monitor support. Rehearse on the target switcher and check level calibration before relying on the meters live.
- The transition styles offered are Mix, Dip, Wipe and DVE. Whether wipe and DVE work depends on your ATEM firmware.
- Quality limits: webcam previews are capped by the Performance preset (Balanced 1080p30, Efficient 720p30, Maximum = what you choose). USB 2.0 cameras and capture cards often cannot do 1080p60. Each camera shown on screen uses CPU and USB bandwidth, so many cameras at once is the first thing to lower.


## Agreement, Quit and Factory reset

- **Agreement:** the first time you open StageTrellis in a browser it shows the Terms of Use & Beta Disclaimer. The app does not load until you tick the box and press I Agree. The acceptance (version and time) is stored only in that browser.
- **Quit:** the Quit button in the top bar (or Settings > System) saves your settings and closes the program.
- **Factory reset (Settings > System):** type RESET, then press the red button. It deletes the settings file, cameras and uploaded stills from this computer (the `.stagetrellis` folder in your home folder, plus the older `.command-hub` folder if it exists), wipes saved layouts, presets, transition choices and the Agreement acceptance from the browser, and closes the program. Pop-out windows say goodbye too. The next start shows the Agreement again. It does not change anything inside your ATEM or cameras.
- Settings now live in `.stagetrellis` in your home folder (older settings are copied over once on first start). Factory reset also removes the local control audit file.

## Show backups

In Settings, open **Show files**. Export includes the local still library and the selected picture. Enable **Include ATEM macros** while connected to download the contents of occupied macro slots. The file also contains local configuration, device information and presets. Store it privately.

Import during rehearsal. StageTrellis checks shortcuts and browser storage before replacing the server configuration. If the connection drops while saving, keep the panel locked and reload the same browser profile after reconnecting. The app restores pending browser data only when its import ID matches the saved show. Check the camera assignments, presets, mixes and rundown before unlocking. Other devices have their own browser storage.

Importing a show closes the previous switcher connection. If the imported show has automatic connection disabled, verify the address in **Settings → Connection** and choose **Connect now**. Check Program and Preview on an independent monitor before switching.

A new backup replaces the local still library, including when the exported library is empty. Older backups without image data leave the library in place. Importing configuration does not write switcher macros.

For hardware macros, choose a trusted backup and select **Restore ATEM macros**. Check the switcher model, address and occupied slots. The app writes the listed slots sequentially, reads back each macro and compares its bytes. It does not run the macros. If a transfer fails, earlier writes remain in place. Inspect the reported slot before retrying. Keep a separate copy of the destination show before restoring.

## Guided setup

Open **Guided setup** on the computer connected to the video equipment. **Find ATEM** listens for local Blackmagic Bonjour advertisements for a few seconds. If discovery is unavailable, enter the IPv4 address manually. **Test ATEM connection** checks the physical switcher even in virtual mode. Testing a different address leaves the existing connection intact until you choose **Use this ATEM**.

Use **Test capture** to preview a frame from the selected card. Check the picture before saving. Test individual cameras after assigning video sources. A video test does not move the camera. Closing the guide releases its test streams. Other panels can still be using a shared camera.

On Windows, `npm run verify:installer` checks the existing local installer against its update block map. It extracts the x64 payload into a temporary directory, compares every file with `release/win-unpacked`, checks for an uninstaller and runs the desktop rehearsal against the extracted app archive. The Windows `verify:native` sequence includes this step.

The check launches the extracted StageTrellis executable three times with an isolated profile and automatic hardware connection disabled. It verifies the local service, saved theme, stable workspace address, clean shutdown and recovery after a truncated settings file. Run `node test/packaged-startup.js` to repeat this check on the unpacked build. These tests leave the installed application and its settings alone. Test the setup wizard and uninstaller separately on a clean machine. Publisher verification still requires a signed release.

## Operator help

If startup stalls, **Retry startup** reloads the window without resetting the saved show. If a shortcut file is damaged, switching keys are suspended. Open **Keys** and restore the displayed defaults, or import a trusted backup. Exporting a show while bindings are unreadable omits those bindings and displays a warning.

StageTrellis saves settings, camera assignments and the still library index before confirming changes. If the main settings file is damaged or missing, startup tries the local `.recovery` copy. Recovery switches off automatic connection. Review the ATEM address and input assignments before reconnecting, then re-enable automatic connection if needed. The first unreadable JSON file is kept beside the settings as `.damaged`. Factory reset removes both copies.

The recovery copy is on the same disk and does not contain the picture files or browser workspace. Keep an exported show on a second device for disk failure or migration.

When the app detects a lost ATEM connection, it cancels pending switcher steps and clears source and cue Undo. A reconnect to the same address starts a new session. Check the switcher output, audio, keyers and camera positions before restarting an interrupted cue. For interrupted media or macro transfers, check the affected slots first. A command already sent can still finish.

From **Help & feedback**, choose **Video lessons and printable checklist**. The guide opens in its own window or tab and uses the bundled files, so it works without internet access.

Open [the operator site](guide/index.html) in a browser for two captioned video lessons, plain-text transcripts, a searchable manual, a printable checklist and versioned release notes. The entire `guide` folder is portable and works offline. It can also be hosted as static files without exposing the control server.

Run `npm run test:guide` to validate offline playback, navigation and layout. To regenerate the recordings on Windows, make FFmpeg with libx264 available on PATH and run `npm run guide:record`. The renderer uses an isolated Electron profile, simulated devices and original illustrated rehearsal slides.

Use the [hardware rehearsal checklist](HARDWARE-REHEARSAL.md) to record physical verification for each installation.

Open **Help & feedback** in the production sidebar or Settings. Search the offline manual by task, read versioned release notes, or download a feedback report. The report includes the message, settings, camera names and recent activity. Review it for private details before sharing it. The app does not send it anywhere. Health can export diagnostics alone.

Opening Help or Health does not request camera access. If device names are unavailable during setup, use the refresh button to allow camera access and list the devices.

Health refreshes at the performance readout interval. The round trip measures communication between this window and the StageTrellis server. HDMI counters come from the current window or an active pop-out. The ATEM protocol number is separate from firmware. Enter the firmware version you verified on the switcher in Health. This note applies only to the current connection in this window and is included in support and feedback downloads. A new connection clears the note.

