'use strict';

/* The X8 Bluetooth tab: a remote for the Tascam X8 through its AK-BT1 adapter, with
   x8_bt.js for the packets. setup.js calls X8BluetoothTab.setUp once, with the location
   and headphones code that this tab shares with the Tascam X8 tab.

   The connection does what TASCAM's own app does (x8_bt.js): flow control with credits, the
   app's 13 start-up requests in one write, and no answer to the keep-alive. It works with an
   AK-BT1 from Chrome on Android and on Linux. ?x8-no-credits in the page's address leaves
   the flow control out.
   Not known: whether the X8 is writing a take while its recording guide is open.

   ?fake-x8 in the address loads x8_bt_fake.js, a fake X8 for trying the tab in a browser. */
(function () {
    const B = window.X8Bluetooth;
    const query = new URLSearchParams(location.search);

    const TEXT = {
        connect: 'Connect to X8',
        batAbsent: 'Bat firmware controls (not installed)',
        batSilent: 'Bat firmware controls (no answer from the X8)',
        disconnect: 'Disconnect',
        notConnected: 'Not connected',
        connecting: 'Connecting…',
        connected: function (name) { return name ? 'Connected to ' + name : 'Connected'; },
        lost: 'Connection lost: press Connect to X8.',
        reconnecting: 'Connection lost. Reconnecting…',
        notReached: 'X8 not found. Press Connect to X8 again to pick it from the browser\u2019s list.',
        noBluetooth: 'This device\u2019s Bluetooth is off or missing. Turn it on, or check that its USB adapter is plugged in.',
        failed: function (message) { return 'Could not connect: ' + message + ' Try again.'; },
        transport: {
            stopped: 'Stopped', standby: 'Standby', recording: 'Recording', playing: 'Playing', paused: 'Paused',
            'search-forward': 'Searching forward', 'search-back': 'Searching back', guide: 'Recording guide'
        },
        transportOther: function (code) { return 'State 0x' + code.toString(16).toUpperCase().padStart(2, '0'); },
        /* A value that the X8 has not sent. */
        none: '–',
        over: 'OVER',
        /* In place of OVER while the X8's files are 32-bit float, which do not clip at 0 dBFS:
           the short text over the meter, and its longer name. */
        above: '>0 dB',
        aboveName: function (input) { return 'Input ' + input + ' is above 0 dBFS. The X8 is recording 32-bit float files, which do not clip at this level.'; },
        levelRows: ['Inputs', 'Tracks'],
        /* Beside the bar of an input that is on its low-gain path, as the X8's own screen says it. */
        lowGain: 'low gain',
        /* Under those words in the bar that stays in view: the inputs' numbers. The line
           has to be no wider than the words low gain, or the bar's top row does not fit a
           360 px phone while it says Recording. So it has numbers only, and all four are
           written as a range. The bars' name for a screen reader has the full sentence. */
        lowGainInputs: function (inputs) {
            return inputs.length === 4 ? '3 to 6' : inputs.join(', ');
        },
        /* The name of the level bars in the bar that stays in view, for a screen reader. */
        miniMeters: function (inputs) {
            const which = inputs.length === 0 ? '' : inputs.length === 1 ? 'Input ' + inputs[0] + ' is on low gain. '
                : 'Inputs ' + inputs.slice(0, -1).join(', ') + ' and ' + inputs[inputs.length - 1] + ' are on low gain. ';
            return 'Input levels. ' + which + 'Go to Levels.';
        },
        /* The X8 gives the battery in eighths of full. */
        batteryLevel: function (level) { return 'Battery ' + level + ' of 8'; },
        batteryLow: 'Low',
        usbPower: 'USB power',
        build: function (build) { return 'bat firmware B' + build; },
        codeInUse: 'Remote code in use',
        lockChecking: 'Checking whether the X8 needs its code\u2026',
        lockSending: 'Sending the Remote code\u2026',
        lockNeedsCode: 'This X8 needs its Remote code.',
        lockWrong: 'Remote code wrong. The right code is on the X8: BAT DETECTOR, SETTINGS, Phone tab.',
        lockSilent: 'No answer from the X8 to the Remote code. Disconnect, then connect again.',
        /* The X8 answered twice that the unlock's time was not later than the last one's.
           Why is not known here. */
        lockTime: 'Remote code not accepted. Connect again.',
        /* Getting the code from the X8 (bat firmware B315): the line above the number while
           the page asks, what to do on the X8 for each of B.CODE_ASK's states 1 to 3 (state
           3 quotes the X8's own button), and why an asking stopped. */
        codeAsking: 'Asking the X8 for its Remote code',
        codeAskWaiting: 'Waiting for the X8 to answer\u2026',
        codeAskStep: function (state, number) {
            return {
                /* {menu} is drawn as the button itself (MENU_ICON): BAT DETECTOR's
                   three-line button opens SETTINGS, and nothing on that screen says so. */
                1: 'On the X8: open BAT DETECTOR, press {menu} at the top left of the screen, then the Phone tab.',
                2: 'On the X8: press {menu} at the top left of the screen, then the Phone tab.',
                3: 'On the X8: press \u201cGive code to phone showing\u00a0' + number + '\u201d.'
            }[state] || TEXT.codeAskWaiting;
        },
        codeAskTimeout: 'The button on the X8 was not pressed within 60 seconds.',
        codeAskSilent: 'No answer from the X8 for 60 seconds. Disconnect, then connect again.',
        codeAskName: 'Get the code from the X8',
        /* The tab's name for each of B.BUTTON that it has a button for. */
        buttonName: function (key) { return { HOME: 'STOP', PREVIOUS_MARK: 'PREV mark', NEXT_MARK: 'NEXT mark' }[key] || key; },
        batDetector: 'BAT DETECTOR',
        batPlayback: 'BAT PLAYBACK',
        /* A pop-up on the X8's screen. The X8 sends only a kind and a number, such as
           ERROR 33, and this line gives the pop-up's words in place of the number where
           they are known. Seen on an X8 with its number: ERROR 7, ERROR 33, CAUTION 5,
           CAUTION 12 and CONFIRM 1 (its question about phantom power). The other cautions
           are from the firmware's notes (docs/HOMEBREW.md there: a caution's number is its
           pop-up code less 4) and have not been seen over Bluetooth. */
        popup: function (text) {
            const words = {
                'ERROR 7': 'non supported', 'ERROR 33': 'no master track',
                'CAUTION 3': 'No File', 'CAUTION 5': 'No Card', 'CAUTION 12': 'No Armed Track', 'CAUTION 17': 'MARK FULL',
                'CAUTION 18': 'NO MASTER TRACK', 'CAUTION 26': 'File Protected', 'CAUTION 27': 'File Length',
                'CONFIRM 1': 'phantom power question'
            }[text];
            const question = text.indexOf('CONFIRM') === 0;
            return 'Message on the X8\u2019s screen: ' + (words || text) + (question ? '. Answer it on the X8.' : '');
        },
        screenClosed: 'BAT DETECTOR is not open on the X8: open it to use the bat commands.',
        /* The X8 reports a settings page open in MANUAL under the bat screen: its inputs are
           muted and it ignores REC. The note's button closes it, and so do Record and Standby
           before they act. */
        pageOpen: 'A MANUAL settings page is open on the X8: its inputs are muted and it cannot record.',
        /* In standby, where the page leaves the page alone (see pageBlocks), and after a
           close that failed. */
        pageOpenSteps: 'A MANUAL settings page is open on the X8: its inputs are muted and it cannot record. On the X8, press PLAY, close the page, then press PLAY again.',
        /* Closing that page from the phone, by opening the LAUNCHER and then BAT DETECTOR. The
           line for a command that follows starts with `pageClosed`. `name` is the command's,
           or empty for the note's own button. */
        closingPage: 'Closing the MANUAL settings page on the X8\u2026',
        pageClosed: 'Closed the MANUAL settings page.',
        /* The note under it then has the steps (pageOpenSteps). */
        pageStayed: function (name) {
            return (name ? name + ': could not' : 'Could not') + ' close the MANUAL settings page.';
        },
        notReopened: 'Closed the MANUAL settings page, but BAT DETECTOR did not open again. If the X8 shows a question, answer it on the X8.',
        /* Standby or Stop pressed, and the recorder is where it was 3 s later. `pageOpen` is
           true when the X8 reports a settings page open in MANUAL. */
        standbyNotTaken: function (name, pageOpen) {
            return pageOpen ? TEXT.notStarted(name)
                : name + ': did not start. If a MANUAL settings page is open on the X8, press PLAY on the X8, close the page, then press PLAY again.';
        },
        stopNotTaken: function (name, pageOpen) {
            return name + ': the X8 is still in standby. ' + (pageOpen ? 'Close the settings page, then try again.'
                : 'Try again. If that fails, check for an open MANUAL settings page (press PLAY on the X8).');
        },
        /* Standby or Record, while the `pageOpen` note under the buttons gives the reason and
           what to do. */
        notStarted: function (name) { return name + ': did not start.'; },
        mode: function (name) { return 'Listening mode ' + name; },
        locating: function (name) { return name + ': getting this device’s location…'; },
        waiting: function (name) { return name + ': sent, waiting for the X8…'; },
        noResult: function (name) { return name + ': no result from the X8 in 8 seconds. Check the X8’s screen, then try again.'; },
        noAnswer: function (name) { return name + ': no answer from the X8. Try again.'; },
        refused: function (name, reason) {
            if (reason === 'unknown') return name + ': the X8 does not know this command. Update the bat firmware.';
            return name + ': the X8 refused (' + reason + ').';
        },
        notOpen: function (name) { return name + ': BAT DETECTOR is not open on the X8. Open it, then try again.'; },
        notSent: function (name) { return name + ': not sent. The connection to the X8 failed.'; },
        /* How far the X8's output is turned down, as the X8's own OUTPUT LEVEL is written. */
        volume: function (down) { return down === B.VOLUME_MUTED ? TEXT.volumeMuted : (down === 0 ? '0' : '-' + down) + ' dB'; },
        /* The slider's lowest place on bat firmware B316 or later: no sound at all. */
        volumeMuted: 'Muted',
        /* Power off (bat firmware B317): the name in its status lines, the question and what
           is lost, why the button is off, and what happened. */
        powerOffName: 'Power off',
        powerOffNeedsBuild: 'Needs bat firmware B317 or later.',
        powerOffNeedsCode: 'To use this, turn on Remote code on the X8: BAT DETECTOR, SETTINGS, Phone tab.',
        powerOffTesting: 'Not available until the CPU test ends.',
        poweringOff: 'The X8 is powering off\u2026',
        powerOffBusy: 'The X8 is busy and did not power off. Try again in a moment.',
        powerOffStayed: 'The X8 did not power off. Try again, or use its power switch.',
        poweredOff: 'X8 powered off. Turn it on at its power switch.',
        preRec: 'PRE REC',
        volumeName: 'X8 volume',
        unknownResult: function (code) { return 'Result ' + code + ' from the X8 is newer than this page. Reload the page.'; }
    };

    /* The bat firmware's result codes, worded after the notices on the X8's own screen
       (result_lines in the firmware's screen/pages.rs). `error` results are shown as errors.
       `mode` is the listening mode's name for results 12 and 13. */
    const RESULTS = {
        1: { text: 'Recording started.' },
        2: { text: 'The X8 was already recording.' },
        3: { text: 'Recording stopped.' },
        4: { text: 'The X8 was already stopped.' },
        5: { text: 'Cannot start: recording guide is on. Turn it off in MANUAL.', error: true },
        6: { text: 'Cannot start: a MANUAL settings page is open. On the X8, press PLAY, close the page, then press PLAY again.', error: true },
        7: { text: 'The X8’s recorder did not respond within 5 s.', error: true },
        8: { text: 'Unknown command. Update the bat firmware on the X8.', error: true },
        9: { text: 'X8 clock set.' },
        10: { text: 'The X8 clock will be set when recording stops.' },
        11: { text: 'Could not set the X8 clock. Try again.', error: true },
        12: { text: function (mode) { return 'Listening mode set to ' + mode + '.'; } },
        13: { text: function (mode) { return mode + ' is not offered on this X8.'; }, error: true }
    };
    const MODE_NAMES = { 1: 'HET', 2: 'COMB', 3: 'FD', 4: 'TE', 5: 'PITCH', 6: '1:1' };

    const REPLY_WAIT_MS = 2000;
    const STATUS_EVERY_MS = 2000;
    /* An X8 that was told to power off and is still connected after this long did not. */
    const POWER_OFF_WAIT_MS = 10000;
    /* The three-line button at the top left of BAT DETECTOR, which opens SETTINGS. */
    const MENU_ICON = '<svg class="x8-menu-icon" viewBox="0 0 20 16" width="20" height="16" role="img" aria-label="the three-line button"><path d="M3 3.5h14M3 8h14M3 12.5h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    /* A micro SD card struck through, before the file line's NO CARD. */
    const NO_CARD_ICON = '<svg class="no-card-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4.5 1.5h5l2.5 2.5v10.5h-7.5z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M1.5 14.5l13-13" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg>';

    /* The X8 does not say when a caution closes, so its line goes after this long. */
    const CAUTION_MS = 8000;
    const RESULT_POLL_MS = 500;
    /* The bat firmware opens its screen half a second after MANUAL is open. */
    const SCREEN_CHECK_MS = 800;
    const RESULT_WAIT_MS = 8000;
    /* The Tascam X8 tab's chime starts about 2 s after the press, which gives a location
       asked for at the press time to arrive. Here the command would go at once, so it
       waits this long at most for the location. */
    const LOCATION_WAIT_MS = 3000;
    /* Between two changes of the headphone volume while its slider is dragged: 5 a second. */
    const VOLUME_EVERY_MS = 200;

    /* Tries to reach an X8 again after its connection dropped, and the wait between them. A
       try itself takes up to x8_bt.js's KNOWN_TRIES_MS. */
    const RECONNECT_TRIES = 4;
    const RECONNECT_GAP_MS = 1500;
    /* A connection that lasted this long starts the count of tries again. A shorter one does
       not, so an X8 at the edge of range is not tried without end. */
    const RECONNECT_STABLE_MS = 60000;
    /* From a stop to the press of REC for standby: longer than the 1 s after which the bat
       firmware presses REC itself when the mix is muted while stopped. */
    const STANDBY_AFTER_STOP_MS = 2500;
    /* A press of REC for Standby, or of STOP to leave standby, that leaves the recorder in the
       same state after this long was not taken. */
    const PRESS_OUTCOME_MS = 3000;
    /* Closing a settings page: the X8 has this long to open the LAUNCHER, then this long to
       open BAT DETECTOR again. MANUAL can take about 3 s to open while it powers up inputs. */
    const LAUNCHER_WAIT_MS = 5000;
    const REOPEN_WAIT_MS = 10000;
    const PAGE_POLL_MS = 400;
    const element = function (id) { return document.getElementById(id); };

    function setUp(shared) {
        const section = element('panel-x8bt');
        /* What setup.js's location code needs of a tab: where its fields are, a status line
           for errors, and a send button to hold back during a lookup. This tab's commands
           wait for the lookup themselves, so nothing is held back. */
        const panel = { section: section, status: element('bt-status'), button: { disabled: false }, idleText: function () { return ''; } };
        /* The same, with the line under Stop, Record and Standby, so their result shows beside
           the button that was pressed. The other line is under Set X8 clock. */
        const recorderPanel = Object.assign({}, panel, { status: element('bt-recorder-status') });
        /* Only the latest press has a result on the page: the other line is cleared. */
        function showResult(where, text, isError) {
            shared.showStatus(where === panel ? recorderPanel : panel, '');
            shared.showStatus(where, text, isError);
        }

        if (query.has('fake-x8')) {
            /* Not on the published page's own address: only a test asks for the fake. */
            const script = document.createElement('script');
            script.src = 'x8_bt_fake.js';
            script.onload = showSupport;
            document.head.append(script);
        }

        function showSupport() {
            const supported = B.supported();
            element('bt-unsupported').hidden = supported;
            element('bt-supported').hidden = !supported;
        }

        /* The X8s this browser remembers (x8_devices.js). The selected one is the X8 that
           Connect to X8 connects to: with the browser's chooser the first time, and after
           that by the device id the browser gave, where the browser allows it. */
        const devices = shared.devices;
        /* The id of the connected device, or null. */
        let connectedId = null;
        /* True after a failed try with a remembered device id: the next press goes straight
           to the chooser, which a browser shows only soon after a tap. */
        let chooserNext = false;
        /* True while a new connection's device is being remembered, which changes the list
           without the user choosing another X8. */
        let remembering = false;

        /* One connection's state. `link` is null when not connected. */
        let link = null;
        let linkState = 'none'; /* none, connecting, connected, reconnecting, lost, off, failed, unreached, no-bluetooth */
        /* Power off: `powerAsking` while the question is shown, and `powerSending` from the
           request until its answer or REPLY_WAIT_MS. `poweringOff` from the X8's answer that
           it took the request, at the clock time `powerAcceptedAt`, until the connection
           ends or POWER_OFF_WAIT_MS have passed with the X8 still connected. The answer
           does not prove that the X8 turns off: a pop-up on its screen can take the press.
           So only a connection that ends within POWER_OFF_WAIT_MS of the answer, with the
           page in view, is taken as the X8 turning off (linkState 'off'). */
        let powerAsking = false;
        let powerSending = false;
        let poweringOff = false;
        let powerAcceptedAt = 0;
        let powerTimer = null;
        /* A connection that dropped by itself is opened again without a press: Chrome on a phone
           ends a page's connection whenever the page is hidden. True from the drop until the X8
           is connected again, the tries run out or the user presses the button. */
        let reconnectWanted = false;
        let reconnectTries = 0;
        let connectedAt = 0;
        let failure = '';
        /* Goes up at each connect and disconnect, so that a wait which began on an earlier
           connection can tell and stop. */
        let session = 0;
        /* unknown, present, absent (refused as unknown), silent (no answer) */
        let bat = 'unknown';
        let batStatus = null;
        /* The app that the X8's settings name. BAT DETECTOR and BAT PLAYBACK run over MANUAL,
           so the settings say MANUAL for them too. */
        let appName = TEXT.none;
        let popupTimer = null;
        /* True while the X8's editor is open because the X8 asked for its code. */
        let editorForCode = false;
        /* Whether the X8 has let this connection in. With its Remote code switch on, bat
           firmware B298 and later drops every packet until the Remote code has unlocked the
           connection. checking, needs-code, sending, wrong, silent, time, or open. */
        let lock = 'checking';
        /* The code of the last unlock sent on this connection, so the same wrong code is
           not sent again, and the time in the last unlock: the X8 takes each unlock only
           with a later time than the one before. */
        let triedCode = null;
        let lastUnlockTime = 0;
        /* The asking for the code that is under way (B.codeAsker), or null; and why the
           last one stopped by itself, for the line under the buttons. */
        let asker = null;
        let askNote = '';
        let busy = false;
        /* A settings page in MANUAL is being closed, or the last try to close it failed. */
        let closingPage = false;
        let closeFailed = false;
        /* Goes up with each recorder press and bat command, so a press's late line does not
           replace the line of a command sent after it. */
        let lineCount = 0;
        let statusTimer = null;
        const waits = [];

        /* The level meters, built once and updated in place. */
        const meters = [];
        /* The bars that get AUTO REC's two lines: each input's, here and in the bar that stays in view. */
        const markTracks = [];
        /* Inputs and tracks come in pairs, 1 and 2, 3 and 4, 5 and 6, as the X8 pairs them for
           stereo. setup.css has a narrow empty column between two pairs, so this is the grid
           column of input or track `n` (1 to 6), counting the column of row names as 1. */
        function meterColumn(n) {
            return String(n + 1 + Math.floor((n - 1) / 2));
        }
        /* Above the bars: the number of the input or track that each column is. */
        (function () {
            const corner = document.createElement('span');
            corner.className = 'meter-row';
            element('bt-meters').append(corner);
            for (let i = 1; i <= 6; i += 1) {
                const number = document.createElement('span');
                number.className = 'meter-number';
                number.textContent = String(i);
                number.style.gridColumn = meterColumn(i);
                element('bt-meters').append(number);
            }
        }());
        TEXT.levelRows.forEach(function (label, row) {
            const name = document.createElement('span');
            name.className = 'meter-row';
            name.textContent = label;
            element('bt-meters').append(name);
            for (let i = 0; i < 6; i += 1) {
                const cell = document.createElement('span');
                cell.className = 'meter';
                cell.style.gridColumn = meterColumn(i + 1);
                const over = document.createElement('span');
                over.className = 'over';
                const track = document.createElement('span');
                track.className = 'track';
                const bar = document.createElement('span');
                bar.className = 'bar';
                const value = document.createElement('span');
                value.className = 'value';
                track.append(bar);
                cell.append(over, track, value);
                /* Under an input's number: a line kept for the words low gain. */
                const path = document.createElement('span');
                path.className = 'path';
                if (row === 0) cell.append(path);
                element('bt-meters').append(cell);
                meters[row * 6 + i] = { cell: cell, over: over, bar: bar, value: value, path: path };
                if (row === 0) markTracks.push(track);
            }
        });

        /* The six inputs again, small, in the row that stays in view while the tab scrolls. */
        const miniMeters = [];
        /* Left of the small bars: the words low gain over the numbers of the inputs it is
           about. The bars are held to the right, so the words come and go without moving them. */
        const gainNote = document.createElement('small');
        gainNote.className = 'gain-note';
        gainNote.hidden = true;
        const gainNoteInputs = document.createTextNode('');
        gainNote.append(TEXT.lowGain, document.createElement('br'), gainNoteInputs);
        element('bt-mini-meters').append(gainNote);
        for (let i = 0; i < 6; i += 1) {
            const track = document.createElement('span');
            /* A wider gap before inputs 3 and 5, so the bars read as three pairs. */
            if (i === 2 || i === 4) track.className = 'pair-start';
            const bar = document.createElement('i');
            track.append(bar);
            element('bt-mini-meters').append(track);
            miniMeters.push({ track: track, bar: bar });
            markTracks.push(track);
        }
        const marks = markTracks.map(function (track) {
            const start = document.createElement('b');
            start.className = 'mark start';
            const end = document.createElement('b');
            end.className = 'mark end';
            start.hidden = true;
            end.hidden = true;
            track.append(start, end);
            return { start: start, end: end };
        });

        function setText(id, text) {
            const target = element(id);
            if (target.textContent !== text) target.textContent = text;
        }

        function durationText(seconds) {
            const pad = function (value) { return String(value).padStart(2, '0'); };
            return Math.floor(seconds / 3600) + ':' + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60);
        }

        function remainingText(seconds) {
            const hours = Math.floor(seconds / 3600);
            const minutes = Math.floor(seconds / 60) % 60;
            if (hours > 0) return hours + ' h ' + minutes + ' min';
            return minutes > 0 ? minutes + ' min' : seconds + ' s';
        }

        /* An input over its top level is OVER in red while the X8's files can clip. A 32-bit
           float file does not clip at 0 dBFS, so there the meter only says that the level is
           above 0 dB, without the red. */
        function showLevels(levels, overload) {
            const float = settingsReady && B.floatFile(settings.value('fileFormat'), settings.value('bitDepth'));
            miniMeters.forEach(function (meter, i) {
                const over = levels !== null && Boolean(overload[i]);
                meter.bar.style.height = levels !== null ? Math.min(99, levels[i]) / 99 * 100 + '%' : '0';
                meter.track.classList.toggle('overload', over && !float);
                meter.track.classList.toggle('above', over && float);
            });
            meters.forEach(function (meter, i) {
                const known = levels !== null;
                const over = known && i < 6 && overload[i];
                meter.bar.style.height = known ? Math.min(99, levels[i]) / 99 * 100 + '%' : '0';
                meter.cell.classList.toggle('overload', over && !float);
                meter.cell.classList.toggle('above', over && float);
                const overText = !over ? '' : float ? TEXT.above : TEXT.over;
                if (meter.over.textContent !== overText) {
                    meter.over.textContent = overText;
                    meter.over.title = over && float ? TEXT.aboveName(i + 1) : '';
                }
                const text = known ? String(levels[i]) : TEXT.none;
                if (meter.value.textContent !== text) meter.value.textContent = text;
            });
        }

        /* Inputs 3 to 6 each have a high-gain and a low-gain path, and the X8 goes to the
           low-gain path on loud sound. An input that the latest bat status (B317) says has
           been on low gain gets a bar in a second colour and the words low gain, here and
           in the bar that stays in view. During a CPU test no status is asked for, so
           nothing is marked then. */
        function showLowGain() {
            const inputs = bat === 'present' && !batSettings.testing() ? B.lowGainInputs(batStatus) : [];
            for (let i = 0; i < 6; i += 1) {
                const low = inputs.indexOf(i + 1) >= 0;
                miniMeters[i].track.classList.toggle('low-gain', low);
                meters[i].cell.classList.toggle('low-gain', low);
                const text = low ? TEXT.lowGain : '';
                if (meters[i].path.textContent !== text) meters[i].path.textContent = text;
            }
            gainNote.hidden = inputs.length === 0;
            const numbers = TEXT.lowGainInputs(inputs);
            if (gainNoteInputs.data !== numbers) gainNoteInputs.data = numbers;
            const name = TEXT.miniMeters(inputs);
            if (element('bt-mini-meters').getAttribute('aria-label') !== name) element('bt-mini-meters').setAttribute('aria-label', name);
        }

        function showApp() {
            const name = batStatus !== null && batStatus.screenOpen ? TEXT.batDetector
                : batStatus !== null && batStatus.playbackOpen ? TEXT.batPlayback : appName;
            setText('bt-app', name);
            setText('bt-bar-app', name);
        }

        /* The current file's name, whole in the list and without its extension in the bar. */
        function showFile(name) {
            /* With no card in, the X8 gives NO CARD as the file's name: shown as a fault. */
            const noCard = /^no card$/i.test((name || '').trim());
            [['bt-file', name || TEXT.none], ['bt-bar-file', name ? name.replace(/\.[^.]+$/, '') : TEXT.none]].forEach(function (pair) {
                const target = element(pair[0]);
                if (target.dataset.shown === pair[1]) return;
                target.dataset.shown = pair[1];
                target.textContent = pair[1];
                target.classList.toggle('no-card', noCard);
                if (noCard) target.insertAdjacentHTML('afterbegin', NO_CARD_ICON);
            });
        }

        /* The battery as an icon filled in eighths; null for a level not known. */
        function showBattery(level) {
            const known = level !== null && level <= 8;
            const low = known && level <= 1;
            /* In the list, and again in the bar that stays in view. */
            ['bt-battery', 'bt-bar-battery'].forEach(function (id) {
                const icon = element(id + '-icon');
                icon.toggleAttribute('hidden', !known);
                element(id).classList.toggle('low', low);
                if (known) {
                    element(id + '-fill').setAttribute('width', String(level * 3));
                    icon.setAttribute('aria-label', TEXT.batteryLevel(level));
                    element(id).title = TEXT.batteryLevel(level);
                } else {
                    element(id).removeAttribute('title');
                }
                setText(id + '-text', known ? (low ? TEXT.batteryLow : '') : level === 9 ? TEXT.usbPower : TEXT.none);
            });
        }

        /* A step of getting the code, with {menu} drawn as the X8's button. */
        function showStep(text) {
            const target = element('bt-code-ask-step');
            if (target.dataset.shown === text) return;
            target.dataset.shown = text;
            target.textContent = '';
            text.split('{menu}').forEach(function (part, index) {
                if (index > 0) target.insertAdjacentHTML('beforeend', MENU_ICON);
                target.append(part);
            });
        }

        function showPopup(command, text) {
            clearTimeout(popupTimer);
            element('bt-popup').hidden = text === '';
            setText('bt-popup', text === '' ? '' : TEXT.popup(text));
            if (text !== '' && command === B.PAYLOAD.CAUTION) popupTimer = setTimeout(function () { showPopup(command, ''); }, CAUTION_MS);
        }

        /* TASCAM's own settings (x8_bt_settings.js). */
        let settingsReady = false;
        const settings = window.X8BluetoothSettings.setUp(element('bt-settings'), send, function (name) { appName = name; showApp(); },
            function () { if (settingsReady) showFromSettings(); });
        settingsReady = true;

        /* PRE REC beside Record: TASCAM's own setting, as in REC SETTINGS. The press only asks,
           and the box shows the X8's value. The line under it is the one REC SETTINGS has,
           which may be in a closed group. */
        const preRec = element('bt-pre-rec');
        preRec.addEventListener('change', function () {
            settings.change('preRec', preRec.checked ? 1 : 0);
        });
        function showPreRec() {
            const value = settings.value('preRec');
            preRec.checked = value === 1;
            preRec.indeterminate = value === undefined;
            preRec.disabled = value === undefined;
            element('bt-pre-rec-row').setAttribute('aria-busy', String(settings.waiting('preRec') !== undefined));
            const text = settings.noteText('preRec');
            element('bt-pre-rec-note').hidden = text === '';
            setText('bt-pre-rec-note', text);
        }

        /* AUTO REC's START LEVEL and END LEVEL as lines on each input's bar, while AUTO REC is
           on, so the levels can be set against what the inputs are doing. Where a line goes
           is from the dB labels of TASCAM's app (x8_bt.js: meterLevelAt), not from a real X8. */
        function showAutoRec() {
            const on = settings.value('autoRec') === 1;
            const texts = {};
            ['start', 'end'].forEach(function (which) {
                const key = which === 'start' ? 'autoRecStart' : 'autoRecEnd';
                const value = settings.value(key);
                const decibels = value === undefined ? null : B.AUTO_REC_DB[value];
                const shown = on && decibels !== null && decibels !== undefined;
                const place = shown ? B.meterLevelAt(decibels) / 99 * 100 + '%' : '';
                marks.forEach(function (mark) {
                    mark[which].hidden = !shown;
                    if (mark[which].style.bottom !== place) mark[which].style.bottom = place;
                });
                const option = B.SETTINGS.find(function (setting) { return setting.key === key; }).options.find(function (one) { return one[0] === value; });
                texts[which] = option ? option[1] : TEXT.none;
            });
            element('bt-auto-rec-key').hidden = !on;
            setText('bt-auto-rec-start', texts.start);
            setText('bt-auto-rec-end', texts.end);
        }

        /* What the tab draws from TASCAM's settings, after any of them changes. */
        function showFromSettings() {
            markRecorder();
            showPreRec();
            showAutoRec();
        }

        /* The files on the X8's card (x8_bt_files.js). */
        const files = window.X8BluetoothFiles.setUp(element('bt-files'), send);

        /* Bat detections and the waterfall (x8_bt_bats.js). `streamBits` is what the X8 was
           last asked to send on this connection: 0 for neither, as a connection starts. */
        const bats = window.X8BluetoothBats.setUp(element('bt-bats'), function () { askForStream(); }, element('bt-bar-fall'));
        let streamBits = 0;
        let streamRefused = false;

        /* BAT DETECTOR's own settings and its CPU test (x8_bt_bat_settings.js). While the test
           runs nothing else is asked of the X8. */
        const batSettings = window.X8BluetoothBatSettings.setUp(element('bt-tuning'), element('bt-bat-settings'), request, function () { show(); }, element('bt-headphones'), function () { return connectedId; });

        /* Bat firmware with bat settings (B303) says what its Mute while recording switch is,
           so Headphones while recording is that switch, as Muted or Playing (x8_bt_bat_settings.js).
           Earlier bat firmware gets the three choices that the Tascam X8 tab has. */
        function muteSwitchKnown() {
            return batStatus !== null && batStatus.build >= B.SETTINGS_BUILD;
        }

        /* A picture of the X8's screen, and touches on it (x8_bt_screen.js). */
        const screen = window.X8BluetoothScreen.setUp(element('bt-screen'), request, send);

        /* The headphone volume, from bat firmware B315: how many dB the X8's output is turned
           down, which the X8 is asked for once on each connection. `volumeDown` is the X8's
           latest answer, or null before it. The slider's value is that number below 0. */
        const volumeSlider = element('bt-volume-slider');
        let volumeDown = null;
        let volumeAsked = false;
        let volumeDragging = false;
        /* Changes sent and not answered yet. */
        let volumePending = 0;

        function volumeOffered() {
            return linkState === 'connected' && lock === 'open' && bat === 'present' && batStatus.build >= B.PHONE_VOLUME_BUILD;
        }

        function volumeNote(text) {
            element('bt-volume-note').hidden = text === '' || !volumeOffered();
            setText('bt-volume-note', text);
        }

        /* While the slider is dragged and until the X8 has answered, the number is the one
           asked for, in the accent colour. After that the slider and the number are the X8's. */
        function showVolume() {
            const offered = volumeOffered();
            element('bt-volume').hidden = !offered;
            if (!offered) volumeNote('');
            volumeSlider.disabled = volumeDown === null || batSettings.testing();
            /* The lowest place is Muted from B316, and -40 dB before. The range is set before
               the value, which the browser holds to the range. */
            if (offered) volumeSlider.min = String(-B.volumeDownMost(batStatus.build));
            const asking = volumeDragging || volumePending > 0;
            if (!asking && volumeDown !== null) volumeSlider.value = String(-volumeDown);
            const shown = asking ? -Number(volumeSlider.value) : volumeDown;
            setText('bt-volume-value', shown === null ? TEXT.none : TEXT.volume(shown));
            volumeSlider.setAttribute('aria-valuetext', shown === null ? TEXT.none : TEXT.volume(shown));
            element('bt-volume-value').classList.toggle('asked', asking && shown !== volumeDown);
            if (offered && !volumeAsked && !batSettings.testing()) askVolume();
        }

        async function askVolume() {
            const mine = session;
            volumeAsked = true;
            const reply = await request(B.batVolume(), settingReply('bat-volume', B.BAT.VOLUME), REPLY_WAIT_MS);
            if (mine !== session) return;
            /* No answer: asked again after the next status from the X8. */
            if (reply === null) volumeAsked = false;
        }

        const sendVolume = B.latestEvery(VOLUME_EVERY_MS, async function (down) {
            if (!link || batStatus === null) return;
            const mine = session;
            volumePending += 1;
            const reply = await request(B.setBatVolume(down, B.volumeDownMost(batStatus.build)), settingReply('bat-volume', B.BAT.VOLUME), REPLY_WAIT_MS);
            if (mine !== session) return;
            volumePending -= 1;
            if (reply === null) volumeNote(TEXT.noAnswer(TEXT.volumeName));
            else if (reply.type === 'refused') volumeNote(TEXT.refused(TEXT.volumeName, reply.reason));
            else volumeNote('');
            showVolume();
        });
        volumeSlider.addEventListener('input', function () {
            volumeDragging = true;
            sendVolume(-Number(volumeSlider.value));
            showVolume();
        });
        volumeSlider.addEventListener('change', function () {
            volumeDragging = false;
            showVolume();
        });

        function clearLive() {
            bats.reset();
            screen.reset();
            settings.reset();
            batSettings.reset();
            files.reset();
            setText('bt-transport', TEXT.none);
            element('bt-transport').dataset.state = '';
            setText('bt-counter', TEXT.none);
            showFile('');
            setText('bt-remaining', TEXT.none);
            showBattery(null);
            showPopup(0, '');
            setText('bt-button-status', '');
            element('bt-button-status').classList.remove('error');
            showLevels(null);
            showResult(panel, '');
        }

        /* Everything that follows from the connection and the bat firmware check. Live
           values are written by the packet handler, not here. */
        /* In a try that no press started, or waiting for the next one with the page shown. */
        function retrying() {
            return linkState === 'reconnecting' || (linkState === 'lost' && reconnectWanted && !document.hidden);
        }

        function markRecorder() {
            const now = element('bt-transport').dataset.state;
            element('bt-stop').setAttribute('aria-pressed', String(now === 'stopped'));
            element('bt-standby').setAttribute('aria-pressed', String(now === 'standby'));
            element('bt-start').setAttribute('aria-pressed', String(now === 'recording'));
            element('bt-standby').hidden = settings.value('recPause') !== 1;
        }

        function show() {
            const connected = linkState === 'connected';
            const state = element('bt-link');
            const target = devices.selected();
            state.textContent = connected ? TEXT.connected(target && target.bluetoothId === connectedId ? target.name : link.name) : linkState === 'connecting' ? TEXT.connecting
                : retrying() ? TEXT.reconnecting : linkState === 'lost' ? TEXT.lost : linkState === 'off' ? TEXT.poweredOff : linkState === 'unreached' ? TEXT.notReached
                : linkState === 'no-bluetooth' ? TEXT.noBluetooth : linkState === 'failed' ? TEXT.failed(failure) : TEXT.notConnected;
            state.classList.toggle('error', !retrying() && ['lost', 'failed', 'unreached', 'no-bluetooth'].includes(linkState));
            const button = element('bt-connect');
            /* While reconnecting, the button stops the tries. */
            const linked = connected || retrying();
            button.textContent = linked ? TEXT.disconnect : TEXT.connect;
            button.classList.toggle('primary', !linked);
            button.disabled = linkState === 'connecting';
            /* Until the X8 lets the connection in, its buttons and state are not shown: the
               X8 would drop every press. */
            const open = connected && lock === 'open';
            element('bt-live').hidden = !open;
            element('bt-lock').hidden = !connected || open;
            const lockNote = element('bt-lock-note');
            const lockedOut = connected && (lock === 'needs-code' || lock === 'wrong');
            const asking = lockedOut && asker !== null;
            lockNote.textContent = asking ? TEXT.codeAsking : lock === 'checking' ? TEXT.lockChecking : lock === 'sending' ? TEXT.lockSending : lock === 'needs-code' ? TEXT.lockNeedsCode
                : lock === 'wrong' ? TEXT.lockWrong : lock === 'time' ? TEXT.lockTime : lock === 'silent' ? TEXT.lockSilent : '';
            lockNote.classList.toggle('error', !asking && (lock === 'wrong' || lock === 'silent' || lock === 'time'));
            lockNote.classList.toggle('quiet', lock === 'checking' || lock === 'sending');
            /* The Remote code is typed in the X8's editor, which opens by itself when the X8
               asks for a code. This button opens it again after Done. */
            element('bt-enter-code').hidden = !lockedOut || asking || shared.editor.isOpen();
            /* The X8 gives its code after a press on its own screen, from B315. While the
               page asks, the number that the X8's button must show takes the buttons' place. */
            element('bt-code-ask-start').hidden = !lockedOut || asking || !B.codeAskOffered(batStatus);
            element('bt-code-ask').hidden = !asking;
            element('bt-lock-buttons').hidden = element('bt-enter-code').hidden && element('bt-code-ask-start').hidden;
            if (asking) {
                setText('bt-code-ask-number', String(asker.number));
                showStep(TEXT.codeAskStep(asker.state, asker.number));
            }
            const askLine = element('bt-code-ask-note');
            askLine.hidden = !lockedOut || asking || askNote === '';
            setText('bt-code-ask-note', askNote);
            /* The field's own label and state follow: not optional, and a refused code is
               marked wrong, not in use. */
            const codeRow = element('x8-code-row');
            const needed = lockedOut;
            const refused = needed && lock === 'wrong' && triedCode !== null ? triedCode : '';
            if (codeRow.dataset.needed !== String(needed) || (codeRow.dataset.refused || '') !== refused) {
                codeRow.dataset.needed = String(needed);
                codeRow.dataset.refused = refused;
                shared.showCodeState();
            }
            const code = selectedCode();
            const codeUsed = open && batStatus !== null && batStatus.codeNeeded && code !== null;
            element('bt-code-banner').hidden = !codeUsed;
            setText('bt-code-banner-text', TEXT.codeInUse);

            /* The bat commands show on an X8 that answers the bat status request. On any
               other X8 the tab is a remote for TASCAM's own firmware. */
            const present = bat === 'present';
            /* On an X8 without the bat firmware the bat commands sit in one closed section,
               switched off, so the reader sees what the firmware adds without a page of
               buttons that do nothing. */
            const missing = open && (bat === 'absent' || bat === 'silent');
            const batBlock = element('bt-bat');
            const fold = element('bt-bat-missing');
            const home = missing ? element('bt-bat-preview') : fold.parentNode;
            if (batBlock.parentNode !== home) {
                if (missing) home.appendChild(batBlock);
                else home.insertBefore(batBlock, fold);
            }
            batBlock.inert = missing;
            batBlock.hidden = !present && !missing;
            fold.hidden = !missing;
            setText('bt-bat-missing-title', bat === 'silent' ? TEXT.batSilent : TEXT.batAbsent);
            setText('bt-build', present ? TEXT.build(batStatus.build) : '');
            files.setDelete(!(present && batStatus.build >= B.DELETE_CODE_BUILD && !batStatus.codeNeeded));
            showApp();
            screen.show(open && present ? batStatus : null, batSettings.testing());
            /* BAT DETECTOR or MANUAL: the one open on the X8 is marked. */
            element('bt-screens').hidden = !present || batStatus.build < B.SCREEN_BUILD;
            section.querySelectorAll('[data-screen]').forEach(function (screenButton) {
                const open = present && (screenButton.dataset.screen === '1' ? batStatus.screenOpen
                    : !batStatus.screenOpen && !batStatus.playbackOpen && appName === 'MANUAL');
                screenButton.setAttribute('aria-pressed', String(open));
            });
            const pageOpen = present && batStatus.screenOpen && batStatus.pageOpen;
            const closable = pageOpen && pageBlocks(batStatus);
            /* While the page is being closed, the line above says so instead. */
            element('bt-page-note').hidden = !pageOpen || closingPage;
            setText('bt-page-note-text', !pageOpen ? '' : closable && !closeFailed ? TEXT.pageOpen : TEXT.pageOpenSteps);
            element('bt-page-close').hidden = !closable;
            element('bt-page-close').disabled = busy;
            const note = present && !batStatus.screenOpen ? TEXT.screenClosed : '';
            element('bt-bat-note').hidden = note === '';
            setText('bt-bat-note', note);
            /* The X8 runs the bat commands only while BAT DETECTOR is open. The buttons that
               open it stay on. */
            const closed = present && !batStatus.screenOpen;
            /* The place of the three choices is hidden, not the choices: they are the Tascam
               X8 tab's too. */
            element('bt-mute-slot').hidden = muteSwitchKnown();
            section.querySelectorAll('#bt-bat .command, #bt-bat .send').forEach(function (command) {
                command.disabled = busy || batSettings.testing() || (closed && command.dataset.screen === undefined);
            });
            /* Where the recorder is now is marked. Standby needs the X8's REC PAUSE on: with it
               off, one press of REC starts a take. */
            markRecorder();
            /* The listening mode the X8 reports is marked on its own button. */
            section.querySelectorAll('[data-mode]').forEach(function (modeButton) {
                modeButton.setAttribute('aria-pressed', String(present && !closed && Number(modeButton.dataset.mode) === batStatus.mode));
            });
            /* The waterfall's strip in the bar is the bat firmware's, like the waterfall. */
            element('bt-bar').classList.toggle('no-bat', !present);
            /* Power off is the last thing on the tab. It is off, with the reason under it,
               on bat firmware before B317 and while the X8's Remote code switch is off. */
            element('bt-power').hidden = !present;
            const powerReason = !present ? '' : batStatus.build < B.POWER_OFF_BUILD ? TEXT.powerOffNeedsBuild
                : !batStatus.codeNeeded ? TEXT.powerOffNeedsCode : batSettings.testing() ? TEXT.powerOffTesting : '';
            if (powerReason !== '') powerAsking = false;
            element('bt-power-off').hidden = powerAsking;
            element('bt-power-off').disabled = powerReason !== '' || poweringOff || powerSending;
            element('bt-power-reason').hidden = powerReason === '';
            setText('bt-power-reason', powerReason);
            element('bt-power-confirm').hidden = !powerAsking;
            showLowGain();
            showVolume();
            askForStream();
        }

        /* Tells the X8 what to send of detections and the waterfall, whenever that differs
           from what it was last told on this connection: after connecting or unlocking,
           and when a box changes. A new connection starts with both off on the X8. */
        function askForStream() {
            if (linkState !== 'connected' || lock !== 'open' || bat !== 'present' || streamRefused) return;
            const wanted = batSettings.testing() ? { detections: false, waterfall: false } : bats.wanted();
            const bits = (wanted.detections ? 1 : 0) | (wanted.waterfall ? 2 : 0);
            if (bits === streamBits) return;
            streamBits = bits;
            send(B.batStream(wanted.detections, wanted.waterfall)).catch(function () { streamBits = null; });
        }

        /* The selected X8's code as 6 digits, or null when it has no whole code. */
        function selectedCode() {
            const target = devices.selected();
            return target ? window.X8Remote.codeDigits(target.code) : null;
        }

        function send(bytes) {
            return link ? link.send(bytes) : Promise.reject(new Error('not connected'));
        }

        /* Sends `bytes` and gives the first packet from the X8 that `match` accepts, or null
           after `ms`, a failed write or a disconnect. A settings section would use this too. */
        function request(bytes, match, ms) {
            return new Promise(function (resolve) {
                const wait = { match: match, resolve: resolve, timer: null };
                wait.done = function (parsed) {
                    clearTimeout(wait.timer);
                    const at = waits.indexOf(wait);
                    if (at >= 0) waits.splice(at, 1);
                    resolve(parsed);
                };
                wait.timer = setTimeout(function () { wait.done(null); }, ms);
                waits.push(wait);
                send(bytes).catch(function () { wait.done(null); });
            });
        }

        function settingReply(type, number) {
            return function (parsed) {
                return parsed.type === type || (parsed.type === 'refused' && parsed.classByte === B.CLASS.SETTING && parsed.number === number);
            };
        }

        function askBatStatus() {
            return request(B.batStatus(), settingReply('bat-status', B.BAT.STATUS), REPLY_WAIT_MS);
        }

        function onPacket(parsed) {
            /* After this packet, whichever it is: the state and REC PAUSE both come in packets. */
            setTimeout(markRecorder, 0);
            if (parsed.type === 'transport') {
                setText('bt-transport', TEXT.transport[parsed.state] || TEXT.transportOther(parsed.code));
                element('bt-transport').dataset.state = parsed.state;
            } else if (parsed.type === 'counter') {
                setText('bt-counter', durationText(parsed.counter));
            } else if (parsed.type === 'remaining') {
                setText('bt-remaining', remainingText(parsed.seconds));
            } else if (parsed.type === 'file-name') {
                showFile(parsed.name);
            } else if (parsed.type === 'meters') {
                showLevels(parsed.inputs.concat(parsed.tracks), parsed.overload);
            } else if (parsed.type === 'bat-detection' || parsed.type === 'waterfall') {
                bats.packet(parsed);
            } else if (parsed.type === 'refused' && parsed.classByte === B.CLASS.SETTING && parsed.number === B.BAT.STREAM) {
                /* Bat firmware that has the commands but not these. */
                streamRefused = true;
                bats.refused();
            } else if (parsed.type === 'setting' || parsed.type === 'date-time' || parsed.type === 'track-gains' || parsed.type === 'track-gain-limits'
                || (parsed.type === 'refused' && parsed.classByte === B.CLASS.SETTING && parsed.number < B.BAT.STATUS)) {
                settings.packet(parsed);
            } else if (parsed.type.indexOf('file-') === 0 && parsed.type !== 'file-name') {
                files.packet(parsed);
            } else if (parsed.type === 'refused' && parsed.classByte === B.CLASS.FILE) {
                files.packet(parsed);
            } else if (parsed.type === 'bat-settings' || parsed.type === 'bat-offered') {
                batSettings.packet(parsed);
            } else if (parsed.type === 'bat-volume') {
                volumeDown = parsed.down;
                showVolume();
            } else if (parsed.type === 'battery') {
                showBattery(parsed.level);
            } else if (parsed.type === 'popup') {
                showPopup(parsed.command, parsed.text);
            } else if (asker !== null && (parsed.type === 'bat-code' || (parsed.type === 'refused' && parsed.classByte === B.CLASS.SETTING && parsed.number === B.BAT.CODE_ASK))) {
                asker.packet(parsed);
            } else if (parsed.type === 'bat-status') {
                bat = 'present';
                /* The page was closed, or opened again: the line about the last one is out of
                   date. */
                const pageWas = batStatus !== null && batStatus.pageOpen;
                if (pageWas !== Boolean(parsed.pageOpen) && batStatus !== null && !busy) showResult(panel, '');
                if (!parsed.pageOpen) closeFailed = false;
                batStatus = parsed;
                batSettings.show(parsed);
                show();
                /* The Remote code switch was turned on during this connection, or the
                   first status request got no answer: the X8 now reads nothing but a
                   status request and the code, so the code is sent as on connecting.
                   start() begins the regular requests again once the X8 has taken it. */
                if (lock === 'open' && parsed.locked) {
                    clearInterval(statusTimer);
                    unlock(session);
                }
            } else if (parsed.type === 'bat-power-off') {
                /* Also here, so that an answer later than powerOff() waits still counts. */
                if (parsed.accepted) powerOffAccepted();
            } else if (parsed.type === 'refused' && parsed.classByte === B.CLASS.BUTTON) {
                const name = TEXT.buttonName(Object.keys(B.BUTTON).find(function (key) { return B.BUTTON[key] === parsed.number; }) || 'Button');
                setText('bt-button-status', TEXT.refused(name, parsed.reason));
                element('bt-button-status').classList.add('error');
            }
            waits.slice().forEach(function (wait) {
                if (wait.match(parsed)) wait.done(parsed);
            });
        }

        function endLink(nextState) {
            session += 1;
            link = null;
            connectedId = null;
            linkState = nextState;
            bat = 'unknown';
            batStatus = null;
            lock = 'checking';
            triedCode = null;
            stopAsking();
            askNote = '';
            streamBits = 0;
            streamRefused = false;
            volumeDown = null;
            volumeAsked = false;
            volumeDragging = false;
            volumePending = 0;
            busy = false;
            powerAsking = false;
            powerSending = false;
            poweringOff = false;
            clearTimeout(powerTimer);
            sayPower('');
            clearInterval(statusTimer);
            waits.slice().forEach(function (wait) { wait.done(null); });
            batSettings.reset();
            show();
        }

        /* Asked once on connecting. No answer is asked again with the regular status
           requests, because the cause is not known and may pass. */
        async function checkBat(mine) {
            const reply = await askBatStatus();
            if (mine !== session || bat === 'present') return;
            if (reply === null) bat = 'silent';
            else if (reply.type === 'refused') bat = reply.reason === 'unknown' ? 'absent' : 'silent';
            show();
        }

        /* The first packet of a connection: a status request in a write of its own, because
           a locked X8 reads only the first packet of a write. The answer says whether the
           X8 wants its code. TASCAM's firmware and bat firmware before B298 refuse the
           request as unknown, and have no lock. No answer is treated the same way. */
        async function openLink(mine) {
            const reply = await askBatStatus();
            if (mine !== session) return;
            if (linkState === 'reconnecting') {
                /* Connected, and the X8 does not answer: the adapter gave no credits. */
                if (reply === null) {
                    const open = link;
                    endLink('lost');
                    if (open) open.disconnect();
                    tryFailed(session);
                    return;
                }
                reconnectWanted = false;
                linkState = 'connected';
            }
            if (reply === null) bat = 'silent';
            else if (reply.type === 'refused') bat = reply.reason === 'unknown' ? 'absent' : 'silent';
            if (reply !== null && reply.type === 'bat-status' && reply.locked) {
                unlock(mine);
                return;
            }
            start(mine);
        }

        function stopAsking() {
            if (asker !== null) asker.stop();
            asker = null;
        }

        /* Asks the X8 for its code, each request in a write of its own, until the owner
           presses the button on the X8's Phone tab or a minute has passed. */
        function startAsking() {
            if (asker !== null || linkState !== 'connected' || (lock !== 'needs-code' && lock !== 'wrong')) return;
            const mine = session;
            askNote = '';
            asker = B.codeAsker({
                send: send,
                changed: function () { if (mine === session) show(); },
                ended: function (outcome, detail) {
                    if (mine !== session) return;
                    asker = null;
                    if (outcome === 'given') takeGivenCode(mine, detail);
                    else if (outcome === 'off') recheck(mine);
                    else {
                        askNote = outcome === 'timeout' ? TEXT.codeAskTimeout : outcome === 'silent' ? TEXT.codeAskSilent : TEXT.refused(TEXT.codeAskName, detail);
                        show();
                    }
                }
            });
            asker.start();
            show();
        }

        /* The code the X8 gave is kept where a typed or scanned one is, on the selected X8,
           and sent as a typed one would be. The list's change is not left to send it: that
           skips a code the X8 has refused on this connection. */
        function takeGivenCode(mine, code) {
            if (!devices.selected()) devices.add();
            remembering = true;
            devices.setCode(devices.selected().id, code);
            remembering = false;
            unlock(mine);
        }

        /* The X8 said its Remote code switch is off: the status says whether the connection
           is still locked. */
        async function recheck(mine) {
            show();
            const reply = await askBatStatus();
            if (mine !== session || (lock !== 'needs-code' && lock !== 'wrong')) return;
            if (reply !== null && reply.type === 'bat-status' && !reply.locked) start(mine);
            else show();
        }

        /* Opens the X8's editor at its Remote code. The keyboard of a phone would cover the
           page, so only a computer gets the cursor in the field. */
        function askForCode() {
            if (!devices.selected()) devices.add();
            if (!shared.editor.isOpen()) {
                editorForCode = true;
                shared.editor.set(true);
            }
            if (window.matchMedia('(pointer: fine)').matches) element('x8-code').focus();
            show();
        }

        /* Sends the selected X8's code, in a write of its own. */
        async function unlock(mine) {
            const code = selectedCode();
            stopAsking();
            askNote = '';
            if (code === null) {
                lock = 'needs-code';
                /* An X8 that can give its code is asked with a button, so the editor stays
                   closed until Enter Remote code is pressed. */
                if (B.codeAskOffered(batStatus)) show();
                else askForCode();
                return;
            }
            lock = 'sending';
            triedCode = code;
            show();
            for (let attempt = 0; attempt < 2; attempt += 1) {
                const now = new Date();
                /* Never the same second twice: the X8 refuses a time that is not later. */
                lastUnlockTime = Math.max(Math.round(now.getTime() / 1000), lastUnlockTime + 1);
                const reply = await request(B.batUnlock(code, lastUnlockTime, -now.getTimezoneOffset()), settingReply('bat-unlock', B.BAT.UNLOCK), REPLY_WAIT_MS);
                if (mine !== session) return;
                if (reply !== null && (reply.type === 'refused' || reply.result === B.UNLOCK.UNLOCKED || reply.result === B.UNLOCK.NO_CODE_NEEDED)) {
                    start(mine);
                    return;
                }
                if (reply === null || reply.result === B.UNLOCK.WRONG_CODE) {
                    lock = reply === null ? 'silent' : 'wrong';
                    if (lock === 'wrong') askForCode();
                    else show();
                    return;
                }
                /* The time was not later than the last unlock's: once more, a second on. */
                await delay(1000);
                if (mine !== session) return;
            }
            lock = 'time';
            show();
        }

        /* The X8 has let the connection in, or has no lock. */
        function start(mine) {
            lock = 'open';
            stopAsking();
            /* The code was accepted, so its digits leave the screen. */
            if (editorForCode) shared.editor.set(false);
            show();
            /* The same first requests as TASCAM's app, in one write. */
            send(B.startUpRequests()).catch(function () {});
            /* Keeps the listening mode, the BAT DETECTOR note and the code's line current.
               A command asks for the status itself while it waits for its result. */
            statusTimer = setInterval(function () {
                if (busy || bat === 'absent' || batSettings.testing()) return;
                if (bat === 'present') {
                    send(B.batStatus()).catch(function () {});
                    batSettings.poll();
                }
                else checkBat(mine);
            }, STATUS_EVERY_MS);
        }

        /* `again` is a try that no press started, after a dropped connection: it uses no chooser. */
        async function connect(again) {
            session += 1;
            const mine = session;
            if (!again) reconnectWanted = false;
            linkState = again ? 'reconnecting' : 'connecting';
            show();
            const target = devices.selected();
            const deviceId = target && target.bluetoothId && (again || !chooserNext) ? target.bluetoothId : null;
            let opened;
            try {
                opened = await B.connect({
                    packet: function (parsed) { if (mine === session) onPacket(parsed); },
                    /* This also follows a pressed Disconnect, which has moved the session on. */
                    disconnected: function () {
                        if (mine !== session) return;
                        /* Within POWER_OFF_WAIT_MS of the X8's answer that it took Power off,
                           this is taken as the X8 turning off: it is not an error and this
                           page does not try to connect again. A host that keeps the
                           connection itself (the Android app) is not told to stop, so it
                           finds the X8 again if the X8 stayed on. A hidden page gets the
                           ordinary path, because Chrome on a phone ends a hidden page's
                           connection whether or not the X8 turned off. */
                        if (poweringOff && Date.now() - powerAcceptedAt < POWER_OFF_WAIT_MS && !document.hidden) {
                            reconnectWanted = false;
                            endLink('off');
                            return;
                        }
                        const answered = lock !== 'checking';
                        endLink('lost');
                        /* A connection on which the X8 never answered was a failed try. */
                        if (!answered && reconnectWanted) {
                            tryFailed(session);
                            return;
                        }
                        if (Date.now() - connectedAt >= RECONNECT_STABLE_MS) reconnectTries = 0;
                        reconnectWanted = reconnectTries < RECONNECT_TRIES;
                        show();
                        /* Straight after a drop the next connection often got no credits (seen
                           from a PC, 2026-12-08), so the first try waits too. On 2026-12-09 that
                           turned out to be Chrome on Linux giving the page no notifications;
                           X8Bluetooth.connect now replaces such a connection. */
                        const now = session;
                        setTimeout(function () { if (now === session) reconnect(); }, RECONNECT_GAP_MS);
                    }
                }, { credits: !query.has('x8-no-credits'), deviceId: deviceId, knownOnly: Boolean(again) });
            } catch (error) {
                if (again) {
                    if (mine === session) tryFailed(mine);
                    return;
                }
                /* Without an adapter, each try fails as if the X8 were away. */
                const available = await B.available();
                chooserNext = deviceId !== null && available;
                if (mine !== session) return;
                /* Closing the browser's chooser without picking an X8 is not a failure. */
                failure = error && error.message ? error.message.replace(/\.$/, '') + '.' : 'reason unknown.';
                /* A remembered X8 did not answer, and by then the press was too long ago for the
                   browser to open its chooser. The next press opens it at once. */
                linkState = !available ? 'no-bluetooth'
                    : error && error.name === 'NotFoundError' ? 'none'
                    : deviceId !== null && error && error.name === 'SecurityError' ? 'unreached' : 'failed';
                show();
                return;
            }
            if (mine !== session) {
                opened.disconnect();
                return;
            }
            chooserNext = false;
            /* A try that no press started has reached the X8 only when the X8 answers (openLink). */
            if (!again) reconnectWanted = false;
            connectedAt = Date.now();
            link = opened;
            linkState = again ? 'reconnecting' : 'connected';
            if (opened.id) {
                connectedId = opened.id;
                /* The remembered id did not connect and the chooser gave another device: the
                   user pressed Connect for the selected X8, so the new id replaces its old one.
                   The chooser can open on the press after the one that tried the remembered id,
                   so this goes by the selected X8's id and not by the id this press tried.
                   Without it the X8 was added a second time with no Remote code (a phone, 2026-12-09). */
                remembering = true;
                const oldId = target ? target.bluetoothId : null;
                if (oldId && opened.chosen && opened.id !== oldId && !devices.findByBluetoothId(opened.id)) devices.clearBluetoothId(target.id);
                devices.takeBluetoothDevice(opened.id, opened.name);
                remembering = false;
            }
            clearLive();
            show();
            /* Waits in the link until the X8's adapter gives its first credits. */
            openLink(mine);
        }

        /* The user ended the connection or the tries to get it back: with the button, or by
           choosing another X8 in the list. A host that keeps the connection itself (the
           Android app) is told through B.onUserDisconnect, because during the tries this
           page has no connection of its own to end. */
        function disconnect() {
            const open = link;
            reconnectWanted = false;
            endLink('none');
            if (open) open.disconnect();
            if (B.onUserDisconnect) B.onUserDisconnect();
        }

        /* A try that no press started did not reach the X8: the next one follows after a wait,
           until the tries run out. */
        function tryFailed(mine) {
            reconnectTries += 1;
            linkState = 'lost';
            if (reconnectTries >= RECONNECT_TRIES) reconnectWanted = false;
            show();
            if (reconnectWanted) setTimeout(function () { if (mine === session) reconnect(); }, RECONNECT_GAP_MS);
        }

        /* Tries the X8 that dropped again, now or when the page is next shown. */
        function reconnect() {
            const target = devices.selected();
            if (!reconnectWanted || linkState !== 'lost' || document.hidden) return;
            if (!target || !target.bluetoothId) {
                reconnectWanted = false;
                return;
            }
            connect(true);
        }
        document.addEventListener('visibilitychange', function () {
            show();
            reconnect();
        });

        const delay = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };

        function sayPower(text, isError) {
            setText('bt-power-status', text);
            element('bt-power-status').classList.toggle('error', Boolean(isError));
        }

        /* The X8 answered that it took Power off. The answer reaches this twice when it is
           in time: from onPacket and from powerOff(). */
        function powerOffAccepted() {
            if (poweringOff) return;
            const mine = session;
            poweringOff = true;
            powerAcceptedAt = Date.now();
            powerAsking = false;
            sayPower(TEXT.poweringOff);
            clearTimeout(powerTimer);
            powerTimer = setTimeout(function () {
                if (mine !== session) return;
                poweringOff = false;
                sayPower(TEXT.powerOffStayed, true);
                show();
            }, POWER_OFF_WAIT_MS);
            show();
        }

        /* Power off, after the question was answered with Power off. One request at a time. */
        async function powerOff() {
            if (!link || poweringOff || powerSending) return;
            const mine = session;
            powerAsking = false;
            powerSending = true;
            sayPower(TEXT.waiting(TEXT.powerOffName));
            show();
            const reply = await request(B.powerOff(), settingReply('bat-power-off', B.BAT.POWER_OFF), REPLY_WAIT_MS);
            if (mine !== session) return;
            powerSending = false;
            if (reply === null) sayPower(TEXT.noAnswer(TEXT.powerOffName), true);
            else if (reply.type === 'refused') sayPower(TEXT.refused(TEXT.powerOffName, reply.reason), true);
            else if (!reply.accepted) sayPower(TEXT.powerOffBusy, true);
            else powerOffAccepted();
            show();
        }
        element('bt-power-off').addEventListener('click', function () {
            if (poweringOff || powerSending) return;
            powerAsking = true;
            sayPower('');
            show();
            element('bt-power-no').focus();
        });
        element('bt-power-no').addEventListener('click', function () {
            powerAsking = false;
            show();
            element('bt-power-off').focus();
        });
        element('bt-power-yes').addEventListener('click', powerOff);

        /* One bat command: the location first, which the X8 attaches to the next command
           only, then the command, then status requests until the X8's result count changes. */
        async function command(name, number, argument) {
            if (busy || !link) return;
            const where = number === B.BAT_COMMAND.START || number === B.BAT_COMMAND.STOP ? recorderPanel : panel;
            showResult(where, '');
            const location = shared.readLocation(where, 'x8-loc');
            if (location === undefined) return;
            const mine = session;
            busy = true;
            lineCount += 1;
            show();
            const finish = function (text, isError) {
                if (mine !== session) return;
                busy = false;
                showResult(where, text, isError);
                show();
            };
            showResult(where, TEXT.locating(name));
            await Promise.race([shared.followedLocation.refresh(), delay(LOCATION_WAIT_MS)]);
            if (mine !== session) return;
            showResult(where, TEXT.waiting(name));

            /* A start that the X8 refuses because a settings page is open in MANUAL (result 6,
               which every build gives from stopped) closes the page and is sent once more. Its
               line then starts with `start`. */
            let start = '';
            for (let tries = 0; ; tries += 1) {
                const status = await sendCommand();
                if (mine !== session) return;
                if (typeof status === 'string') {
                    finish(start + status, true);
                    return;
                }
                if (status.result === 6 && number === B.BAT_COMMAND.START && tries === 0 && recorderState() === 'stopped') {
                    const closed = await closePageFirst(name);
                    if (mine !== session) return;
                    if (closed === null) {
                        busy = false;
                        show();
                        return;
                    }
                    start = closed;
                    showResult(where, start + TEXT.waiting(name));
                    continue;
                }
                if (status.result === 6 && status.pageOpen) {
                    finish(start + TEXT.notStarted(name), true);
                    return;
                }
                const result = RESULTS[status.result];
                if (!result) {
                    finish(start + TEXT.unknownResult(status.result), true);
                    return;
                }
                const mode = MODE_NAMES[status.resultMode] || 'Mode ' + status.resultMode;
                const text = typeof result.text === 'function' ? result.text(mode) : result.text;
                finish(start + text + status.note, Boolean(result.error));
                return;
            }

            /* Sends the command, with the location first, and waits for its result. Gives the
               bat status that has the result, with the location's `note` added, or the line
               for a command that got no result. */
            async function sendCommand() {
                /* The count before the command. It wraps at 256, so only a change is looked for. */
                const before = await askBatStatus();
                if (mine !== session) return '';
                if (before === null || before.type !== 'bat-status') return before === null ? TEXT.noAnswer(name) : TEXT.refused(name, before.reason);
                const latest = shared.followedLocation.latest(location);
                if (latest.latitude !== null) {
                    /* Always with the accuracy when this device gave one: every firmware that
                       reads this packet reads the accuracy too. */
                    send(B.batLocation(latest.latitude, latest.longitude, window.X8Remote.accuracyStep(latest.accuracy))).catch(function () {});
                }
                /* The time is read as the packet is made, after the waits above. */
                const accepted = await request(B.batCommand(number, argument, new Date()), settingReply('bat-command', B.BAT.COMMAND), REPLY_WAIT_MS);
                if (mine !== session) return '';
                if (accepted !== null && accepted.type === 'refused') return TEXT.refused(name, accepted.reason);
                if (accepted !== null && !accepted.accepted) return TEXT.notOpen(name);
                const deadline = Date.now() + RESULT_WAIT_MS;
                while (Date.now() < deadline) {
                    await delay(RESULT_POLL_MS);
                    if (mine !== session) return '';
                    const status = await askBatStatus();
                    if (mine !== session) return '';
                    if (status !== null && status.type === 'bat-status' && status.resultCount !== before.resultCount) {
                        return Object.assign({}, status, { note: latest.note });
                    }
                }
                return TEXT.noResult(name);
            }
        }

        /* Whether the page may close a settings page open in MANUAL, from a bat status
           (B318 and later): only while stopped. In standby or during a take, opening the
           LAUNCHER might end the take, and the stock firmware's own hold of HOME refuses to
           open it while recording. */
        function pageBlocks(status) {
            return status.type === 'bat-status' && status.screenOpen && status.pageOpen && recorderState() === 'stopped';
        }

        /* Waits until `check` gives true, asking every PAGE_POLL_MS for up to `ms`. False when
           the time ran out or the connection changed. */
        async function until(mine, ms, check) {
            const deadline = Date.now() + ms;
            while (Date.now() < deadline) {
                await delay(PAGE_POLL_MS);
                if (mine !== session) return false;
                if (await check()) return true;
                if (mine !== session) return false;
            }
            return false;
        }

        /* Closes a settings page left open in MANUAL under BAT DETECTOR, as a person would
           by holding HOME and opening BAT DETECTOR again: the X8 opens the LAUNCHER, then
           MANUAL on its main screen with BAT DETECTOR over it. Gives 'closed', 'stayed' (the
           LAUNCHER did not open) or 'not-reopened'. */
        async function closeSettingsPage(mine) {
            try {
                await send(B.openLauncher());
            } catch (error) {
                return 'stayed';
            }
            /* BAT DETECTOR closes a moment after the app changes. Asked to open before then, it
               would stay closed. */
            const left = await until(mine, LAUNCHER_WAIT_MS, async function () {
                await send(B.getSetting(B.SETTING_APP)).catch(function () {});
                const status = await askBatStatus();
                return appName === 'LAUNCHER' && status !== null && status.type === 'bat-status' && !status.screenOpen;
            });
            if (!left) return 'stayed';
            try {
                await send(B.batScreen(true, false, false));
            } catch (error) {
                return 'not-reopened';
            }
            const back = await until(mine, REOPEN_WAIT_MS, async function () {
                const status = await askBatStatus();
                return status !== null && status.type === 'bat-status' && status.screenOpen && !status.pageOpen;
            });
            send(B.getSetting(B.SETTING_APP)).catch(function () {});
            return back ? 'closed' : 'not-reopened';
        }

        /* Closes the page before a recorder button's press or command, with the progress in
           the line under those buttons. Gives the start of the line for what follows, or
           null when the page did not close: the line then says why. The buttons are off
           meanwhile. */
        async function closePageFirst(name) {
            const mine = session;
            const wasBusy = busy;
            busy = true;
            lineCount += 1;
            show();
            closingPage = true;
            showResult(recorderPanel, TEXT.closingPage);
            const outcome = await closeSettingsPage(mine);
            if (mine !== session) return null;
            busy = wasBusy;
            closingPage = false;
            closeFailed = outcome === 'stayed';
            show();
            if (outcome === 'closed') return TEXT.pageClosed + ' ';
            showResult(recorderPanel, outcome === 'stayed' ? TEXT.pageStayed(name) : TEXT.notReopened, true);
            return null;
        }

        /* A press on an item of the bar that stays in view goes to the item's section, just
           under the bar, and opens any closed group the section is in. The place the page
           was at is kept in the browser's history, so Back returns to it: the entry left
           gets its scroll position, and a new entry is added for the section. The address
           stays the same, so the tabs' own handling of the address (setup.js) sees nothing. */
        function jumpTo(target) {
            for (let node = target.parentNode; node && node.nodeType === 1; node = node.parentNode) {
                if (node.tagName === 'DETAILS') node.open = true;
            }
            const from = window.scrollY;
            const most = document.documentElement.scrollHeight - window.innerHeight;
            const top = Math.max(0, Math.min(most, Math.round(target.getBoundingClientRect().top + from - element('bt-bar').offsetHeight - 8)));
            /* For the keyboard: the next Tab goes on from the section. */
            if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
            target.focus({ preventScroll: true });
            if (Math.abs(top - from) < 2) return;
            try {
                history.replaceState(Object.assign({}, history.state, { x8btScroll: from }), '');
                history.pushState({ x8btScroll: top }, '');
            } catch (error) {
                /* Some embedded views refuse this. The page still scrolls. */
            }
            window.scrollTo(0, top);
        }
        window.addEventListener('popstate', function (event) {
            if (event.state && typeof event.state.x8btScroll === 'number') window.scrollTo(0, event.state.x8btScroll);
        });
        section.querySelectorAll('[data-jump]').forEach(function (item) {
            item.addEventListener('click', function () { jumpTo(element(item.dataset.jump)); });
        });
        element('bt-bar-fall').addEventListener('click', function () { jumpTo(bats.waterfall); });

        /* Start-up */

        element('bt-enter-code').addEventListener('click', askForCode);
        element('bt-code-ask-start').addEventListener('click', startAsking);
        element('bt-code-ask-cancel').addEventListener('click', function () {
            stopAsking();
            show();
        });
        shared.editor.onChange(function () {
            if (!shared.editor.isOpen()) editorForCode = false;
            show();
        });
        /* The mark moves when the X8 answers the next status request. */
        section.querySelectorAll('[data-screen]').forEach(function (button) {
            button.addEventListener('click', function () {
                const name = button.textContent;
                showResult(recorderPanel, '');
                const playing = ['playing', 'paused', 'search-forward', 'search-back'].indexOf(element('bt-transport').dataset.state) >= 0;
                send(B.batScreen(button.dataset.screen === '1', appName === 'MANUAL', playing)).then(function () {
                    return delay(SCREEN_CHECK_MS);
                }).then(function () {
                    return send(B.batStatus());
                }).catch(function () { showResult(recorderPanel, TEXT.notSent(name), true); });
            });
        });

        element('bt-connect').addEventListener('click', function () {
            if (linkState === 'connected' || retrying()) disconnect();
            else connect();
        });
        section.querySelectorAll('[data-button]').forEach(function (button) {
            button.addEventListener('click', function () {
                /* The X8 answers a press only by refusing it. An accepted press shows as a
                   change of the state above the buttons. */
                setText('bt-button-status', '');
                element('bt-button-status').classList.remove('error');
                send(B.pressButton(B.BUTTON[button.dataset.button])).catch(function () {
                    setText('bt-button-status', TEXT.notSent(TEXT.buttonName(button.dataset.button)));
                    element('bt-button-status').classList.add('error');
                });
            });
        });
        const C = B.BAT_COMMAND;
        element('bt-clock').addEventListener('click', function () { command(element('bt-clock').textContent, C.SET_CLOCK, 0); });
        /* The argument is the Headphones while recording choice: 0 the X8's setting, 1 muted, 2 playing.
           Where Muted and Playing are the X8's switch itself, the take uses the switch: 0. */
        element('bt-start').addEventListener('click', function () {
            command(element('bt-start').textContent, C.START, muteSwitchKnown() ? 0 : shared.muteChoice());
        });
        /* One press of an X8 button for a recorder button, with the result in the line under
           those buttons. The X8 answers a press only by refusing it. A press that it ignores,
           as it ignores REC while a settings page is open in MANUAL, shows only as no change
           of the recorder's state. `from` is the state the press is meant to leave, and
           `notTaken` gives the line for a press that did not leave it. */
        async function pressFor(name, key, from, notTaken, start) {
            const mine = session;
            const press = ++lineCount;
            start = start || '';
            showResult(recorderPanel, start.trim());
            try {
                await send(B.pressButton(B.BUTTON[key]));
            } catch (error) {
                showResult(recorderPanel, TEXT.notSent(name), true);
                return;
            }
            await delay(PRESS_OUTCOME_MS);
            /* A later press or command has its own line. */
            if (mine !== session || press !== lineCount || recorderState() !== from) return;
            showResult(recorderPanel, start + notTaken(name, batStatus !== null && batStatus.pageOpen), true);
        }
        const recorderState = function () { return element('bt-transport').dataset.state; };
        /* The bat firmware's stop command answers "already stopped" in standby, so standby is
           left with the X8's own STOP button. */
        element('bt-stop').addEventListener('click', function () {
            const name = element('bt-stop').textContent;
            if (busy) return;
            if (recorderState() === 'standby') pressFor(name, 'HOME', 'standby', TEXT.stopNotTaken);
            else command(name, C.STOP, 0);
        });
        /* Standby is one press of REC from stopped. From a take it is a stop first. The bat
           firmware may then go to standby by itself, 1 s after the stop, so the page waits
           longer than that and presses REC only if the X8 is still stopped. */
        element('bt-standby').addEventListener('click', async function () {
            const name = element('bt-standby').textContent;
            const mine = session;
            if (busy || recorderState() === 'standby') return;
            if (recorderState() !== 'stopped') {
                await command(name, C.STOP, 0);
                await delay(STANDBY_AFTER_STOP_MS);
                if (mine !== session) return;
            }
            if (recorderState() !== 'stopped') return;
            let start = '';
            if (batStatus !== null && pageBlocks(batStatus)) {
                start = await closePageFirst(name);
                if (start === null || mine !== session) return;
            }
            pressFor(name, 'REC', 'stopped', TEXT.standbyNotTaken, start);
        });
        /* The note's own button: only the page is closed. */
        element('bt-page-close').addEventListener('click', async function () {
            if (busy || batStatus === null || !pageBlocks(batStatus)) return;
            const mine = session;
            const start = await closePageFirst('');
            if (start !== null && mine === session) showResult(recorderPanel, TEXT.pageClosed);
        });
        section.querySelectorAll('[data-mode]').forEach(function (button) {
            button.addEventListener('click', function () { command(TEXT.mode(button.textContent), C.LISTEN, Number(button.dataset.mode)); });
        });

        /* Selecting or forgetting an X8 while another is connected ends that connection. A
           new name shows in the connection's line. */
        devices.onChange(function () {
            const target = devices.selected();
            if (remembering) return;
            /* A code typed or scanned while the X8 waits for one is sent as soon as it is
               whole, unless the X8 has already refused that same code. */
            if (linkState === 'connected' && (lock === 'needs-code' || lock === 'wrong') && target && target.bluetoothId === connectedId) {
                const code = selectedCode();
                if (code !== null && code !== triedCode) {
                    unlock(session);
                    return;
                }
            }
            if (linkState === 'connected' && connectedId !== null && (!target || target.bluetoothId !== connectedId)) disconnect();
            else show();
        });

        /* For tests from the browser's console, with the packets of x8_bt.js. For example, the
           first bytes of the X8's memory: await X8BluetoothTab.request(X8Bluetooth.readMemory(
           0x80000000, 16), function (parsed) { return parsed.type === 'memory'; }, 2000) */
        window.X8BluetoothTab.request = request;

        /* For a host that keeps the connection itself (the Android app):
           - attach() takes a connection that the host already holds, as a press of Connect
             to X8 would, when this page has none and is not getting one. The host's
             X8Bluetooth.connect then gives it at once.
           - devices is the list of remembered X8s, for their Remote codes. */
        window.X8BluetoothTab.attach = function () {
            if (link === null && linkState !== 'connecting' && linkState !== 'reconnecting') connect();
        };
        window.X8BluetoothTab.devices = devices;

        showSupport();
        clearLive();
        showFromSettings();
        show();
        return panel;
    }

    window.X8BluetoothTab = { setUp: setUp };
}());
