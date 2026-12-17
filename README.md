# Bat recorder setup by sound

A static page for a phone, published at [remote.oversample.com](https://remote.oversample.com/). It sets a bat recorder's clock and settings by playing sound at it. One tab controls a Tascam X8 over Bluetooth instead.

| Tab | Sound | Sends |
|---|---|---|
| Tascam X8 | AudioMoth chime, after a tone for the remote | Date, time and UTC offset; a command (set clock, start or stop recording, or a listening mode); optional location |
| X8 Bluetooth | None: Web Bluetooth to the X8's AK-BT1 adapter (Chrome or Edge, on Android or a computer) | REC, HOME, PLAY and MARK presses; with bat firmware B298 or later, the same commands and location as the Tascam X8 tab. Shows the X8's state, counter, file name, recording time left and levels |
| AudioMoth | AudioMoth chime, with an optional tone first | The same, plus optional location and deployment ID |
| PippyG | Our own encoder for the PippyG's chirp (`pippyg_chirp.js`) | Device ID, location, date and time, wake and sleep times, recording mode, trigger level, recording length |

## Running it

The page has no build step. To try it on this computer:

```bash
python3 -m http.server 8743
```

Then open <http://localhost:8743/>. To use it on a phone, publish this folder on any https host. Getting the phone's location needs https.

When you change a CSS or JS file, raise the `?v=` number on every link to it in `index.html`. GitHub Pages lets browsers keep each file for 10 minutes, so without the new number a phone can show the new page with the old script and stylesheet.

The page is published with GitHub Pages from `main`; `CNAME` gives it the address remote.oversample.com. The X8's SETTINGS, Phone tab shows a QR code for `https://remote.oversample.com/#x8`, which opens the Tascam X8 tab. `#x8bt` opens the X8 Bluetooth tab.

## Files

`audiomothchime.js` and `audiomothchime_connector.js` are unmodified copies of Open Acoustic Devices' MIT-licensed library (`LICENSE-audiomoth.txt`).

`setup.js` runs the page and the three tabs that work by sound. `x8_remote.js` makes the Tascam X8 tab's commands. `x8_devices.js` is the list of remembered X8s. `x8_favourites.js` is the list of favourites: named sets of the bat settings. `x8_bt.js` is the X8's Bluetooth protocol (framing, packets, the Web Bluetooth connection), `x8_bt_tab.js` is the X8 Bluetooth tab, `x8_bt_settings.js` its X8 settings section, `x8_bt_files.js` its BROWSE group, `x8_bt_bats.js` its bat detections and waterfall, `x8_bt_bat_settings.js` BAT DETECTOR's own settings, its tuning and its CPU test, `x8_bt_screen.js` the picture of the X8's screen and touches on it, and `x8_bt_fake.js` is a fake X8 that the page loads only when its address has `?fake-x8`.

The chirp encoder has not been tried on a real PippyG. To test it:

```bash
node --test tools/test_pippyg_chirp.mjs
```

`tools/chime_render.mjs` runs the AudioMoth encoder in Node and writes a chime to a WAV file:

```bash
node tools/chime_render.mjs --rate 192000 --unix 1793000000 --tz 660 --out chime.wav
```

## The Tascam X8

The X8's bat detector firmware is in the [oversample-tascam-firmware](https://github.com/pengowray/oversample-tascam-firmware) repository, and the chime decoder in the `chime` crate of the [Oversample](https://github.com/pengowray/oversample) repository. The chime decoder's tests use a render from `tools/chime_render.mjs`.

The Tascam X8 tab's buttons each play a 0.5 s tone, then a chime whose deployment ID holds the command, once. [docs/PHONE_REMOTE.md](https://github.com/pengowray/oversample-tascam-firmware/blob/main/docs/PHONE_REMOTE.md) in the firmware repository describes the format. The X8 needs Phone remote turned on (SETTINGS, Phone tab) and BAT DETECTOR open. Start recording and Stop recording work on firmware B249 and later; Set X8 clock and the listening mode buttons need B257 or later. Builds B239 to B248 used an earlier format and ignore this page's commands.

From firmware B273, the X8's Phone tab has a `Remote code` switch, off by default. While it is on, the X8 shows a 6-digit code there and acts only on commands sent with that code. Press Edit (or Add an X8) and type the code into the Remote code field, or from B292 scan the QR code on the X8's Phone tab, whose link ends in the code (`#x8-493817`); the page shows "Remote code in use" above the commands, with the digits only in the open editor, and sends a 2-byte check made from the code with every command (SipHash-2-4, in `x8_remote.js`). With the field empty, the page sends the earlier format with no code, which B249 to B272 read. Firmware before B283 makes a new code each time the X8 is powered on; later firmware keeps it. With `Send accuracy to the X8` ticked (off by default, firmware B293 or later), a command whose location came from this device also carries the location's accuracy, which the X8 writes to the recording's GUANO `Loc Accuracy`. To test the IDs this page sends against the firmware's test vectors:

```bash
node --test tools/test_x8_remote.mjs
```

The Chime test button plays plain chimes for 1 minute, for the X8's PHONE TIME screen (SETTINGS, Phone tab, Phone time; on B239 to B256, SETTINGS, Tests tab), which shows the time each chime holds.

To test a recording on any firmware, record the chime on the X8 at 192 kHz, copy the WAV file to the computer, and run this in the Oversample repository:

```bash
cargo run --release -p chime --example decode_wav -- FILE.wav
```

## X8 settings on the X8 Bluetooth tab

The X8 settings section changes TASCAM's own settings, on any firmware: SAMPLE, FILE FORMAT, BIT DEPTH or BIT RATE and REC PAUSE (REC SETTINGS); each track's GAIN and LOW CUT, and each input's GAIN LOW or HIGH and MIC or LINE (INPUT SETTINGS); each track's monitor LEVEL and PAN, and the MASTER LEVEL (MIXER); SPEAKER, MIC TRIM, MS DECODE and REVERB (I/O SETTINGS); DATE/TIME, set from this device's clock (SYSTEM); TEMPO, BEAT, ACCENT, SOUND and LEVEL (METRONOME). REC SETTINGS also has RECORDING GUIDE, PRE REC, DUAL REC, TIME FILE INCREMENT and AUTO REC. The open app is shown with the recorder's state. A second row of X8 buttons has REW, FF, and the previous and next mark. PRE REC is also a checkbox beside Record in Bat commands, for the same setting; after a change of PRE REC, AUTO REC or REC PAUSE from the page, the page asks the X8 for the settings that the change also changes (`TIED` in `x8_bt_settings.js`), because the X8 is not known to send them by itself. The settings are rows of `X8Bluetooth.SETTINGS` in `x8_bt.js`, and `x8_bt_settings.js` draws the controls from that table. A setting is in the table only when the stock firmware and TASCAM's app agree on its message number and argument layout. Left out: phantom power and its voltage, INPUT SELECT, STEREO LINK, AUTO GAIN, LIMITER, NOISE GATE, EQ, the metronome's START / STOP, signature and CLICK, and the camera, mark, power, tuner and playback settings.

A control shows the value the X8 last sent. A press asks the X8 for the change, and the control moves when the X8 answers. A refusal or no answer is said under the control, which keeps the X8's value. A double-click on a slider, or a press on the number beside it, sets LEVEL to 0 dB, PAN to the centre, or a metronome setting to its default; a stereo linked pair at the centre goes back to L20 and R20. A link icon is shown in front of a track's LOW CUT, LEVEL or PAN while the X8's reply for it has the stereo link bit (0x40 on the track number). GAIN has no such bit and no link icon.

The bar that stays in view while the tab scrolls has the recorder's state, the six input levels and the take's time; under them the open app, the current file's name without its extension and the battery; then, while the Waterfall box is ticked, a strip 24 px high with the newest columns of the waterfall; then X8 volume. Each item is a button that scrolls to its section (X8 buttons, Levels, the list with App, File and Battery, the waterfall), opening any closed group around it. The jump adds an entry to the browser's history with `history.pushState`, at the same address, and each entry's state holds a scroll position (`x8btScroll`), so Back returns to where the page was.

Levels: an input's overload bit shows as OVER in red. While FILE FORMAT is WAV and BIT DEPTH is 32-bit float (`floatFile` in `x8_bt.js`), it shows as `>0 dB` in grey instead, because such a file does not clip at 0 dBFS. While AUTO REC is on, AUTO REC START LEVEL and END LEVEL are lines across each input's bar, in Levels and in the bar that stays in view. A line's place comes from the dB labels of TASCAM's app (`METER_DB` and `meterLevelAt` in `x8_bt.js`), taking the level byte to be on the label's scale. That has not been checked against a real X8.

## Bat detections and the waterfall

Bat firmware B303 and later also shows Bat settings: BAT DETECTOR's own settings, in the X8's pages (Sound, Detect, Record, Phone, Tests) and with its names. The listening mode's tuning is under the Listening mode buttons, and the X8 is retuned while the slider moves. Remote code is shown and can be changed only on the X8. The CPU test is at the end of Tests: the page starts it on the X8, shows its progress and reads its results, the same text as in `CPU_TEST.TXT`. While it runs the page asks the X8 for nothing else. All of this has been used with a real X8 with B304.

Bat firmware B305 and later also shows X8 screen, a picture of the X8's screen. A tap or a drag on the picture touches the X8's screen. It needs the X8's Remote code switch on. A picture takes 4 to 9 s on a real X8.

Bat firmware B315 and later adds three controls (`PHONE_VOLUME_BUILD` in `x8_bt.js`) and the Longer PRE REC switch (setting 20); on earlier builds they are not shown. X8 volume is a slider in the bar that stays in view while the tab scrolls: 0 dB to -40 dB below the X8's own volume control (message 0x424D), read once after connecting and sent at most 5 times a second while the slider moves. It turns down everything the X8 plays, and the X8 keeps it over power-off. From bat firmware B316 (`MUTE_BUILD`) the slider has one more place below -40 dB, the value 41, which the page shows as Muted; `&fake-x8-build=316` is a fake X8 with it. Not used with a real X8. "Turn X8 screen off" in the X8 screen group turns the backlight fully off and on (0x424E), needs no Remote code, and follows bit 4 of the status flags, so a touch on the X8 changes the button back. Mono is a switch in Bat settings, Sound (setting 19). None of the three has been used with a real X8.

Bat firmware B316 and later also reports and sets PITCH's factor (`PITCH_FACTOR_BUILD` in `x8_bt.js`, bat setting 39): while PITCH is the listening mode, "PITCH: divide frequency by" with 4, 8, 10, 16, 20 and 32 shows under the mode buttons, as FD's and TE's choices do.

A settings page left open in MANUAL (such as INPUT SETTINGS) under BAT DETECTOR mutes the X8's inputs, and the X8 then ignores REC. Bit 5 of the bat status's flags (offset 8) is read as that page being open; bat firmware B318 and later sets it, and B318 has not been used with a real X8. While it is set, a red note under Stop and Record says so, with a Close page button while the X8 is stopped. Standby closes the page first, and so does Record when the X8 refuses it with result 6 (every build gives that from stopped with a page open), before it is sent once more; their line then starts with `Closed the MANUAL settings page.` In standby the page is left open, with the steps in the note, since opening the LAUNCHER then might end the take, and the stock firmware's hold of HOME refuses to while recording. To close it, the page opens the LAUNCHER (message 0x0D04, value 0) and then BAT DETECTOR, as a hold of HOME and a press of BAT DETECTOR would: the X8 opens MANUAL on its main screen. Opening MANUAL while it is already open would not close the page, because the X8 tells its screen only about a change of app. This has not been tried on an X8. Standby, and Stop while in standby, are presses of the X8's REC and HOME buttons, which the X8 answers only by a change of the recorder's state: when the state has not changed 3 s after the press, the line under those buttons says so, and before B318 it gives an open page as the thing to check. The results of the listening mode buttons and Set X8 clock are in a line under Set X8 clock; a new press clears both lines. `&fake-x8-page=open` is a fake X8 with a page open, which ignores REC and HOME; with `&fake-x8-build=318` it also reports the page. Opening another app closes the fake's page; `FakeX8.appStays` makes it ignore that, and `FakeX8.staysClosed` keeps BAT DETECTOR from opening again.

Two boxes ask bat firmware B298 for its detections (on to begin with) and its waterfall (off to begin with); the choice is kept in this browser (`x8_bt_bats.js`). The latest detection is shown large, with its range, length, level and age, above the four before it and counts since connecting. A bat call's block is filled for 5 seconds. The page makes no sound.

The waterfall is a canvas, one of the X8's 40 ms columns to a CSS pixel, so a phone shows about the last 13 seconds, newest at the right. Rows, column time and top frequency come from each packet's header. Lost columns show as a gap. A ring marks each detection at its peak frequency, in the column that was newest when its packet arrived. The frequency under the pointer or finger is shown below the canvas. With the fake X8, `FakeX8.dropColumns = 40` loses columns once, and `FakeX8.hasStream = false` is bat firmware without these.

## BROWSE on the X8 Bluetooth tab

The BROWSE group lists the X8's current folder, opens a folder, goes up a folder, makes a file the current one (PLAY then plays it), and deletes a file after a question that names it (`x8_bt_files.js`). The packets are the ones TASCAM's app sends. The X8 takes file commands only while it is stopped. Rename, protect, new folders and a file's information are not there: the app's code for them was not read.

`x8_bt.js` never builds or sends payload-class commands 0x50 to 0x57, which upload to the X8 and are guessed to start a firmware update.

## Remembered X8s

Both X8 tabs share a list of remembered X8s, kept in this browser (`x8_devices.js`). Each has a name, its Remote code, and the Web Bluetooth device's id and name once it has been connected. The list's row is at the top of both tabs: a menu to switch or add, and Edit, which opens the name, the Remote code, the Bluetooth device and `Forget this X8`. The first X8 is remembered when `Add an X8` is pressed (Tascam X8 tab), a code is scanned, or a Bluetooth connection is made.

A scanned link with a code (`#x8-493817`) selects the remembered X8 that has that code; or gives the code to the selected X8, if it has none; or adds a new X8 with it.

After a Bluetooth connection the device's id is kept on the selected X8. The next `Connect to X8` connects to that device without the browser's chooser, where the browser has `navigator.bluetooth.getDevices`; when that fails the chooser opens.

```bash
node --test tools/test_x8_devices.mjs
```

## The X8 Bluetooth tab

The tab has been used with a real AK-BT1 and bat firmware B298, from Chrome on Android and on Linux (`#enable-web-bluetooth` in chrome://flags). The protocol was read from TASCAM's stock firmware; [docs/BLUETOOTH.md](https://github.com/pengowray/oversample-tascam-firmware/blob/main/docs/BLUETOOTH.md) in the firmware repository describes it. REC, HOME, PLAY and MARK are TASCAM's own remote buttons and need no bat firmware. The bat commands use message numbers that bat firmware B298 adds (0x4240 status, 0x4241 command, 0x4242 location); the page asks for the status on connecting and shows the commands only when the X8 answers it. From bat firmware B301 the page also has BAT DETECTOR and MANUAL buttons (0x4246), and PLAY plays the current file; on B298 to B300, PLAY in BAT DETECTOR switches between the two screens. A pop-up on the X8's screen is shown under the recorder's state, by the number the X8 sends and, for the few that have been seen, its words. The location field is the same element as on the Tascam X8 tab, moved to whichever of the two tabs is open. So is the Headphones while recording choice of three on bat firmware before B303. From B303 the tab shows two choices in its place, Muted and Playing, which are the X8's Mute while recording switch (bat setting 3): a press changes the switch at any time, also during a take, and Record then sends 0 as its argument, so the take uses the switch. With the X8's Remote code switch on, bat firmware B298 drops every packet of a connection until the page has sent the Remote code: the page's first packet is a status request in a write of its own, and when the status says the connection is locked, the page sends an unlock (0x4243) made from the selected X8's code, or asks for the code. `?fake-x8=locked` is a fake X8 with the code 493817.

On bat firmware B315 and later (`CODE_ASK_BUILD` in `x8_bt.js`) the locked page also has `Get the code from the X8`, so the 6 digits need not be typed. The page picks a number from 10 to 99 and sends it in message 0x424F (a SET with the number at offset 6), alone in a write, once a second for up to 60 seconds. The X8 answers with a state at offset 6 and the number at offset 7: 0 its Remote code switch is off, 1 no bat screen is open, 2 a bat screen other than SETTINGS, Phone tab is open, 3 the Phone tab shows the button `Give code to phone showing` with the number, 4 the button was pressed, with the code's six ASCII digits at offsets 8 to 13. The page shows the number and what to do on the X8 for states 1 to 3, ignores an answer with another number, keeps the given code on the selected X8 as a typed one is kept, and sends the usual unlock. After the press the code crosses Bluetooth unencrypted. The button is not shown on builds before B315, which the page knows from the status reply it reads while locked. `B.codeAsker` in `x8_bt.js` is the asking, apart from the page. Not used with a real X8 yet.

To try the tab with no adapter, open `http://localhost:8743/?fake-x8#x8bt`: a fake X8 with bat firmware B315 (`&fake-x8-build=305` for an earlier build). Asked for its code, `?fake-x8=locked` answers 3 times each that no bat screen is open, that another bat screen is open and that its button is shown, and then gives the code; `&fake-x8-phone-screen=none`, `other` or `phone` keeps it at one of the three, and `FakeX8.give()` in the console presses the button. `?fake-x8=stock` is an X8 without bat firmware, `?fake-x8=silent` one that never answers the bat packets, and `?fake-x8=unsupported` a browser without Web Bluetooth. In the browser console, `FakeX8` has switches for the rest: `FakeX8.nextResult = 5`, `FakeX8.screenOpen = false`, `FakeX8.givesResults = false`, `FakeX8.drop()`, and for remembered devices `FakeX8.chooserPick = 1` (the second of two fake X8s), `FakeX8.hasGetDevices = false`, `FakeX8.needsAdvertisement = true`, `FakeX8.outOfRange = true`. The fake's tracks 1 and 2 are stereo linked (`FakeX8.settings.stereoLink`). The fake is a fake `navigator.bluetooth`, so the page's own connection code runs against it.

The connection does what TASCAM's Android app does: the serial port service's flow control (credits), every write with response, the app's 13 start-up requests in one write, and no answer to the X8's keep-alive. `?x8-no-credits` leaves the flow control out, in case the first test with an adapter needs it.

The Android app (the `batchi-chime-android` repository) shows this page and keeps the connection itself, so that it lasts while the page is hidden. It puts its own function in place of `X8Bluetooth.connect`, and uses three things of the tab: `X8Bluetooth.onUserDisconnect`, which the tab calls when the user ends the connection or the tries to get it back; `X8BluetoothTab.attach()`, which takes a connection the app already holds; and `X8BluetoothTab.devices`, the remembered X8s, for their Remote codes. In a browser none of the three is used.

```bash
node --test tools/test_x8_bt.mjs
```

## History

This page moved here from `web/recorder-setup/` in `batchi-tascam-oversample-colab`. Its earlier history is in that repository, from commit 015292d to 14c18d1.
