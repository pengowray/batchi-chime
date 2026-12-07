'use strict';

/* Plays chimes (unmodified AudioMoth library) and chirps (pippyg_chirp.js) from
   the three recorder tabs. Saved in this browser: the selected tab and the
   PippyG and clock-set choices, the remembered X8s with their codes (x8_devices.js), and how the X8 tabs' location is
   updated from this device. Location and deployment ID are never saved, because a stale one would go
   into recordings without anyone noticing. */
(function () {
    const TEXT = {
        play: 'Play chimes for 1 minute',
        playAfterTone: 'Play 10 s tone, then chimes',
        stop: 'Stop chimes',
        stopToneAndChimes: 'Stop tone and chimes',
        waiting: 'Waiting for the first chime to start.',
        stoppedEarly: 'Stopped before the first chime.',
        noAudio: 'This browser cannot play audio from a web page. Open this page in a different browser.',
        failed: 'Audio failed to start: reason unknown. Press the button to try again.',
        triggerVeryHighFirmware8: 'On firmware 8, Very high records continuously.',
        remoteClock: 'Set X8 clock',
        remoteStart: 'Start recording',
        remoteStop: 'Stop recording',
        remoteCancel: 'Cancel',
        /* After "Start recording" in the status line, by the Headphones while recording choice. */
        remoteStartMute: ['', ', headphones muted', ', headphones playing'],
        remoteMode: function (mode) { return 'Listening mode ' + mode; },
        remotePlaying: function (name) { return name + ': playing chime\u2026'; },
        remotePlayed: function (name, notes, code) {
            const how = code ? 'with the remote code' : 'without a remote code';
            return name + ': chime played ' + how + '. Listen for ' + notes + ' from the X8.';
        },
        codeUnused: 'Not in use',
        codeUnusedDetail: 'Only if the X8 asks for a code. Its Phone tab shows it.',
        codeBanner: 'Remote code in use',
        codeInUse: 'In use',
        codeInUseDetail: 'Sent with every command.',
        /* On the X8 Bluetooth tab. */
        codeInUseDetailBluetooth: 'Sent once, when connecting.',
        codeShort: 'Needs 6 digits',
        codeWrong: 'Wrong code',
        codeLabel: 'Remote code (optional)',
        /* On the X8 Bluetooth tab while the X8 waits for its code. */
        codeLabelNeeded: 'Remote code',
        codeEmptyDetail: 'Shown on the X8 in SETTINGS, Phone tab.',
        deviceAdd: 'Add an X8',
        deviceEdit: 'Edit',
        deviceDone: 'Done',
        /* The Bluetooth device that this browser was given for the selected X8. Every X8 has
           the same Bluetooth name, so the id the browser made for it is shown as well. */
        bluetoothNone: 'Not connected yet',
        bluetoothUnnamed: 'Name shown after the next connection',
        bluetoothId: function (id) { return 'ID in this browser: ' + id; },
        codeInvalid: "Remote code not valid: enter the 6 digits on the X8's Phone tab, or clear the field.",

        remoteCancelled: function (name) { return name + ': cancelled.'; },
        notesRising: 'two rising notes',
        notesFalling: 'two falling notes',
        noteHigh: 'one high note',
        chirp: 'Play settings chirp',
        chirpAgain: 'Play settings chirp again',
        chirpIdle: "This device's clock needs to be right. The chirp contains its local time and the settings above.",
        chirpWaiting: 'Waiting for the next whole second to play the chirp.',
        chirpMisread: 'Older firmware can misread a chirp without warning, so check the first recording\'s time and location.',
        locating: "Getting this device's location",
        locationRefused: 'Location permission refused: allow location for this page, or type the latitude and longitude.',
        locationInsecure: 'Secure page needed: this browser offers location only on https. Type the latitude and longitude.',
        locationNotFound: 'Location not found: try again, or type the latitude and longitude.',
        locationInvalid: 'Location not valid: enter the latitude, a comma, then the longitude, such as -37.8136, 144.9631.',
        latitudeInvalid: 'Latitude not valid: the first number must be from -90 to 90.',
        longitudeInvalid: 'Longitude not valid: the second number must be from -180 to 180.',
        locationAccuracy: function (metres) {
            return 'Accuracy \u00b1' + (metres < 1000 ? Math.round(metres) + ' m' : (metres / 1000).toFixed(1) + ' km');
        },
        /* After the status line of a command whose location could not be updated in time. */
        locationOld: function (time) { return ' Location not updated since ' + time + '.'; },
        locationNone: ' No location sent: this device has not given one yet.',
        idNotHex: 'Deployment ID not hexadecimal: use only 0 to 9 and A to F.',
        deviceIdInvalid: 'Device ID not valid: enter a whole number from 0 to 255.'
    };

    /* As the X8 shows it: two groups of 3 digits. */
    function codeText(digits) {
        return digits.slice(0, 3) + ' ' + digits.slice(3);
    }

    function chimes(count) {
        return count === 1 ? '1 chime' : count + ' chimes';
    }

    /* The connector starts each chime on the next whole second that is at
       least this far ahead. The page uses the same rule to show the time in
       the chime, because the library does not report it. */
    const MINIMUM_DELAY_MS = 200;
    const GAP_BETWEEN_CHIMES_MS = 1000;
    const RUN_LIMIT_MS = 60000;
    const CHIME_LIMIT = 20;
    const TONE_MS = 10000;
    const AUDIO_START_TIMEOUT_MS = 2000;
    /* The longest chime, with location and deployment ID, lasts under 3.5 s. */
    const CHIME_END_TIMEOUT_MS = 5000;
    /* Longer than the 15 s the browser allows a location lookup, and time to answer the
       permission prompt. Some prompts can be left open and then give no answer at all. */
    const LOCATION_WAIT_MS = 30000;
    const MINUTES_PER_DAY = 1440;

    const STORAGE_KEY = 'bat-recorder-setup';
    const DEFAULT_WAKE_MINUTES = 18 * 60;
    const DEFAULT_SLEEP_MINUTES = 7 * 60;
    const DEFAULT_TRIGGER_CODE = 1; /* The manual calls 48 Normal. */

    /* Recording length per file, by recording length code. */
    const LENGTH_MB = ['3.8', '8', '12', '16'];
    const LENGTH_S_BAT = [5, 10, 15, 20];
    const LENGTH_S_BIRD = [40, 79, 119, 160];

    /* The hours each Recording Mode option keeps at each end of the awake period. */
    const BIRD_EXTRA_HOURS = [0, 0, 2, 3, 4];

    const RealAudioContext = window.AudioContext || window.webkitAudioContext;

    const element = (id) => document.getElementById(id);

    function loadSaved() {
        try {
            const value = JSON.parse(localStorage.getItem(STORAGE_KEY));
            return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
        } catch (error) {
            return {};
        }
    }

    const saved = loadSaved();

    let chirpPlayed = false;

    function save() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
        } catch (error) {
            /* Private windows can refuse storage. The page still works. */
        }
    }

    /* Text helpers */

    function pad(value) {
        return String(value).padStart(2, '0');
    }

    function dateText(date) {
        return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
    }

    function timeText(date) {
        return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
    }

    function zoneText(date) {
        const minutes = -date.getTimezoneOffset();
        const size = Math.abs(minutes);
        return 'UTC' + (minutes < 0 ? '-' : '+') + pad(Math.floor(size / 60)) + ':' + pad(size % 60);
    }

    function clockText(minutes) {
        const wrapped = (minutes + MINUTES_PER_DAY) % MINUTES_PER_DAY;
        return pad(Math.floor(wrapped / 60)) + ':' + pad(wrapped % 60);
    }

    function durationText(minutes) {
        const hours = Math.floor(minutes / 60);
        const rest = minutes % 60;
        const parts = [];
        if (hours > 0) parts.push(hours + (hours === 1 ? ' hour' : ' hours'));
        if (rest > 0) parts.push(rest + ' minutes');
        return parts.join(' ');
    }

    function showClock() {
        const now = new Date();
        element('time').textContent = timeText(now);
        element('date').textContent = dateText(now);
        element('zone').textContent = zoneText(now);
        setTimeout(showClock, 1000 - now.getMilliseconds());
    }

    /* Panels. Each has a send button, a status line, and its own idle text. */

    function audiomothIdleText() {
        const hasLocation = element('am-loc').value.trim() !== '';
        const hasId = element('am-id').value.trim() !== '';
        let list = "this device's date, time and UTC offset";
        if (hasLocation && hasId) list = "this device's date, time, UTC offset, location and deployment ID";
        else if (hasLocation) list = "this device's date, time, UTC offset and location";
        else if (hasId) list = "this device's date, time, UTC offset and deployment ID";
        return "This device's clock needs to be right. The chime contains " + list + '.';
    }

    const panels = {
        x8: {
            section: element('panel-x8'),
            button: element('x8-send'),
            status: element('x8-status'),
            sendLabel: () => TEXT.play,
            idleText: () => '',
            send: sendX8
        },
        audiomoth: {
            section: element('panel-audiomoth'),
            button: element('audiomoth-send'),
            status: element('audiomoth-status'),
            sendLabel: () => element('am-clock-set').checked ? TEXT.playAfterTone : TEXT.play,
            idleText: audiomothIdleText,
            send: sendAudiomoth
        },
        pippyg: {
            section: element('panel-pippyg'),
            button: element('pippyg-send'),
            status: element('pippyg-status'),
            sendLabel: () => chirpPlayed ? TEXT.chirpAgain : TEXT.chirp,
            idleText: () => TEXT.chirpIdle,
            send: sendPippyg
        }
    };

    /* Any new status replaces an error, so it also clears the mark on that error's field. */
    function showStatus(panel, text, isError) {
        panel.status.textContent = text;
        panel.status.classList.toggle('error', Boolean(isError));
        panel.section.querySelectorAll('[aria-invalid]').forEach(function (field) {
            field.removeAttribute('aria-invalid');
        });
    }

    /* The second part stays on one line, so the date never breaks at a hyphen. */
    function showPlayed(panel, count, chimeTime) {
        const latest = document.createElement('span');
        latest.className = 'latest';
        latest.textContent = 'Latest chime: ' + dateText(chimeTime) + ' ' + timeText(chimeTime);
        showStatus(panel, count + ' of up to ' + CHIME_LIMIT + ' chimes played. ');
        panel.status.append(latest);
    }

    function showIdle(panel) {
        showStatus(panel, panel.idleText());
    }

    /* The send button reads the fields once, when it is pressed. So during a run a change
       to a field would look applied but not be, and the fields are locked. */
    function lockFields(panel, locked) {
        panel.section.querySelectorAll('input, select, .plain:not(.run)').forEach(function (control) {
            control.disabled = locked;
        });
    }

    /* A run is one press: audio that is starting, playing or waiting to repeat. */

    let run = null;

    function nextChimeTime(now) {
        let delay = 1000 - now.getMilliseconds();
        if (delay < MINIMUM_DELAY_MS) delay += 1000;
        return new Date(now.getTime() + delay);
    }

    function finish(thisRun, showResult) {
        run = null;
        clearTimeout(thisRun.startTimer);
        clearTimeout(thisRun.gapTimer);
        clearTimeout(thisRun.endTimer);
        clearInterval(thisRun.toneTimer);
        if (thisRun.wakeLock) thisRun.wakeLock.release().catch(function () {});
        /* Closing the context silences anything that is playing. */
        if (thisRun.context) thisRun.context.close().catch(function () {});
        thisRun.panel.button.disabled = false;
        thisRun.panel.button.textContent = thisRun.panel.sendLabel();
        lockFields(thisRun.panel, false);
        showResult();
    }

    function failRun(thisRun) {
        if (run !== thisRun) return;
        finish(thisRun, function () {
            const text = thisRun.count === 0 ? TEXT.failed : 'Audio stopped after ' + chimes(thisRun.count) + '. Press the button to try again.';
            showStatus(thisRun.panel, text, true);
        });
    }

    /* A context at the chirp's own rate plays it without the browser's resampler, which
       lowers its 12 kHz carrier. Older browsers can refuse this option. */
    function newAudioContext(sampleRate) {
        if (sampleRate) {
            try {
                return new RealAudioContext({ sampleRate: sampleRate });
            } catch (error) {
                /* The default rate below still plays the chirp. */
            }
        }
        return new RealAudioContext();
    }

    /* Call during a press: iOS only starts audio that is created during one.
       Calls `ready` once the audio is running. `sampleRate` is optional. */
    function startRun(panel, ready, sampleRate) {
        const thisRun = { panel: panel, context: null, connector: null, wakeLock: null, count: 0, deadline: 0 };
        run = thisRun;
        lockFields(panel, true);
        try {
            thisRun.context = newAudioContext(sampleRate);
            /* Safari 16.4 and later: play even with the side switch on silent. */
            if (navigator.audioSession) navigator.audioSession.type = 'playback';
            const timeout = new Promise(function (resolve) { setTimeout(resolve, AUDIO_START_TIMEOUT_MS); });
            Promise.race([thisRun.context.resume(), timeout]).then(function () {
                if (run !== thisRun) return;
                if (thisRun.context.state !== 'running') {
                    failRun(thisRun);
                    return;
                }
                ready(thisRun);
            }).catch(function () { failRun(thisRun); });
        } catch (error) {
            failRun(thisRun);
        }
        return thisRun;
    }

    /* Chimes, for the X8 and AudioMoth tabs */

    function playNextChime(thisRun, playChime) {
        const now = new Date();
        const chimeTime = nextChimeTime(now);
        const wait = chimeTime.getTime() - now.getTime();

        thisRun.startTimer = setTimeout(function () {
            thisRun.count += 1;
            showPlayed(thisRun.panel, thisRun.count, chimeTime);
        }, wait);

        thisRun.endTimer = setTimeout(function () { failRun(thisRun); }, wait + CHIME_END_TIMEOUT_MS);

        playChime(thisRun.connector, now, function () {
            if (run !== thisRun) return;
            clearTimeout(thisRun.endTimer);
            if (thisRun.count >= CHIME_LIMIT || Date.now() >= thisRun.deadline) {
                finish(thisRun, function () {
                    showStatus(thisRun.panel, 'Stopped automatically after 1 minute. ' + chimes(thisRun.count) + ' played.');
                });
            } else {
                thisRun.gapTimer = setTimeout(function () { playNextChime(thisRun, playChime); }, GAP_BETWEEN_CHIMES_MS);
            }
        });
    }

    function startChimeLoop(thisRun, playChime) {
        thisRun.panel.button.textContent = TEXT.stop;
        showStatus(thisRun.panel, TEXT.waiting);
        thisRun.deadline = Date.now() + RUN_LIMIT_MS;
        playNextChime(thisRun, playChime);
    }

    function toneText(secondsLeft) {
        return 'Move the switch to CUSTOM now. Tone ends in ' + secondsLeft + ' s.';
    }

    function playToneThenChimes(thisRun, playChime) {
        let secondsLeft = TONE_MS / 1000;
        thisRun.toneTimer = setInterval(function () {
            secondsLeft -= 1;
            if (secondsLeft > 0) showStatus(thisRun.panel, toneText(secondsLeft));
        }, 1000);
        thisRun.endTimer = setTimeout(function () { failRun(thisRun); }, TONE_MS + CHIME_END_TIMEOUT_MS);
        thisRun.connector.playTone(TONE_MS, function () {
            if (run !== thisRun) return;
            clearInterval(thisRun.toneTimer);
            clearTimeout(thisRun.endTimer);
            startChimeLoop(thisRun, playChime);
        });
    }

    function startChimes(panel, withTone, playChime) {
        if (!RealAudioContext) {
            showStatus(panel, TEXT.noAudio, true);
            return;
        }
        panel.button.textContent = withTone ? TEXT.stopToneAndChimes : TEXT.stop;
        showStatus(panel, withTone ? toneText(TONE_MS / 1000) : TEXT.waiting);
        const thisRun = startRun(panel, function (started) {
            /* The library calls new window.AudioContext() once per connector.
               A constructor that returns an object makes "new" give that object. */
            window.AudioContext = function () { return started.context; };
            started.connector = new window.AudioMothChimeConnector();
            if (withTone) playToneThenChimes(started, playChime);
            else startChimeLoop(started, playChime);
        });
        /* Some phones turn the screen off after 30 s, which would stop the timers.
           Browsers offer this only on https and localhost. */
        if (navigator.wakeLock) {
            navigator.wakeLock.request('screen').then(function (lock) {
                if (run === thisRun) thisRun.wakeLock = lock;
                else lock.release().catch(function () {});
            }).catch(function () {});
        }
    }

    function sendX8() {
        startChimes(panels.x8, false, function (connector, now, done) {
            connector.playTime(now, null, null, null, done);
        });
    }

    /* The phone remote: 1 s of quiet noise for Bluetooth speakers, a short tone, which wakes
       the X8's chime decoders, then a chime with the command in its deployment ID. docs/PHONE_REMOTE.md in the oversample-tascam-firmware
       repository is the format. Each press plays once. The commands set a state, so a press
       that the X8 did not hear can simply be pressed again. */
    const REMOTE_COMMAND_START = 1;
    const REMOTE_COMMAND_STOP = 2;
    const REMOTE_COMMAND_SET_CLOCK = 3;
    const REMOTE_COMMAND_LISTEN = 4;
    const REMOTE_TONE_MS = 500;
    /* The decoders may have taken the tone for a chime, and then wait a moment after it ends.
       The connector then adds up to 1.2 s to reach a whole second, and the X8 keeps listening
       for 6 s after the tone. */
    const REMOTE_WAIT_AFTER_TONE_MS = 800;

    /* Quiet white noise before the tone. Bluetooth speakers and headphones often sleep
       while silent and take a moment to wake, which would cut off the start of the tone.
       White noise has no peak at 18 kHz, so it does not wake the X8's decoders itself. */
    const LEAD_IN_MS = 1000;
    const LEAD_IN_FADE_MS = 50;
    const LEAD_IN_LEVEL = 0.03;

    function playLeadIn(context, done) {
        const length = Math.round(context.sampleRate * LEAD_IN_MS / 1000);
        const fade = Math.round(context.sampleRate * LEAD_IN_FADE_MS / 1000);
        const buffer = context.createBuffer(1, length, context.sampleRate);
        const samples = buffer.getChannelData(0);
        for (let i = 0; i < length; i += 1) {
            /* Fades in and out, so the noise starts and ends without a click. */
            const gain = Math.min(1, i / fade, (length - 1 - i) / fade);
            samples[i] = (Math.random() * 2 - 1) * LEAD_IN_LEVEL * gain;
        }
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        source.onended = done;
        source.start();
    }

    function playRemote(thisRun, command, argument, location, code) {
        const name = thisRun.panel.name;
        showStatus(thisRun.panel, TEXT.remotePlaying(name));
        thisRun.endTimer = setTimeout(function () { failRun(thisRun); }, LEAD_IN_MS + CHIME_END_TIMEOUT_MS);
        playLeadIn(thisRun.context, function () {
            if (run !== thisRun) return;
            clearTimeout(thisRun.endTimer);
            playRemoteTone(thisRun, command, argument, location, code);
        });
    }

    /* `code` is the Remote code's 6 digits, or null to send the command without one. */
    function playRemoteTone(thisRun, command, argument, location, code) {
        const name = thisRun.panel.name;
        thisRun.endTimer = setTimeout(function () { failRun(thisRun); }, REMOTE_TONE_MS + CHIME_END_TIMEOUT_MS);
        thisRun.connector.playTone(REMOTE_TONE_MS, function () {
            if (run !== thisRun) return;
            clearTimeout(thisRun.endTimer);
            thisRun.gapTimer = setTimeout(function () {
                thisRun.endTimer = setTimeout(function () { failRun(thisRun); }, CHIME_END_TIMEOUT_MS + REMOTE_WAIT_AFTER_TONE_MS);
                /* The check in a coded ID covers the chime's time, so the page works out the
                   time the connector will send and gives the connector the same offset. */
                const date = new Date();
                const time = window.X8Remote.chimeTime(date);
                /* A location that follows this device was asked for again at the press, and
                   the tone has given the answer time to arrive. */
                const latest = followedLocation.latest(location);
                /* Firmware before B293 refuses a command with an accuracy, so one goes only
                   when Send accuracy is ticked and this device gave an accuracy to send. */
                const step = element('x8-send-accuracy').checked ? window.X8Remote.accuracyStep(latest.accuracy) : 0;
                const id = step > 0 ? window.X8Remote.accurateId(code, step, command, argument, time.unixTime, time.utcOffsetMinutes)
                    : code ? window.X8Remote.codedId(code, command, argument, time.unixTime, time.utcOffsetMinutes)
                    : window.X8Remote.plainId(command, argument);
                /* The connector sends the ID's bytes in reverse order. */
                thisRun.connector.playTimeAndDeploymentID(date, time.utcOffsetMinutes, latest.latitude, latest.longitude, id.slice().reverse(), function () {
                    if (run !== thisRun) return;
                    thisRun.count += 1;
                    finish(thisRun, function () { showStatus(thisRun.panel, TEXT.remotePlayed(name, thisRun.panel.notes, code) + latest.note); });
                });
            }, REMOTE_WAIT_AFTER_TONE_MS);
        });
    }

    /* Start recording's argument: 0 uses the X8's Mute while recording switch, 1 mutes the
       headphones for this take and 2 plays them. B273 to B305 change the switch instead. */
    function muteChoice() {
        return Number(document.querySelector('input[name="x8-mute"]:checked').value);
    }

    function sendRemote(panel, command, argument) {
        if (!RealAudioContext) {
            showStatus(panel, TEXT.noAudio, true);
            return;
        }
        const code = readCode(panel);
        if (code === undefined) return;
        showCodeBanner();
        const location = readLocation(panel, 'x8-loc');
        if (location === undefined) return;
        followedLocation.refresh();
        panel.button.textContent = TEXT.remoteCancel;
        startRun(panel, function (started) {
            window.AudioContext = function () { return started.context; };
            started.connector = new window.AudioMothChimeConnector();
            playRemote(started, command, argument, location, code);
        });
    }

    /* All the X8 tab's command buttons share one status line. `notes` are the X8's beeps in
       its headphones when the command works. */
    function remotePanel(button, label, name, notes, command, argument) {
        const panel = {
            section: element('panel-x8'),
            button: button,
            status: element('x8-remote-status'),
            remote: true,
            name: name,
            notes: notes,
            sendLabel: () => label,
            idleText: () => '',
            send: function () {
                /* Start recording reads its argument and its name in the status line at the press. */
                const mute = command === REMOTE_COMMAND_START ? muteChoice() : 0;
                panel.name = name + TEXT.remoteStartMute[mute];
                sendRemote(panel, command, command === REMOTE_COMMAND_START ? mute : argument);
            }
        };
        return panel;
    }

    const remotePanels = [
        remotePanel(element('x8-clock'), TEXT.remoteClock, TEXT.remoteClock, TEXT.noteHigh, REMOTE_COMMAND_SET_CLOCK, 0),
        remotePanel(element('x8-start'), TEXT.remoteStart, TEXT.remoteStart, TEXT.notesRising, REMOTE_COMMAND_START, 0),
        remotePanel(element('x8-stop'), TEXT.remoteStop, TEXT.remoteStop, TEXT.notesFalling, REMOTE_COMMAND_STOP, 0)
    ].concat(Array.from(document.querySelectorAll('#panel-x8 [data-mode]'), function (button) {
        const mode = button.textContent;
        return remotePanel(button, mode, TEXT.remoteMode(mode), TEXT.noteHigh, REMOTE_COMMAND_LISTEN, Number(button.dataset.mode));
    }));

    /* Field checks. Each returns the value, or shows an error and returns undefined. */

    /* On a touch screen, focus would open the keyboard, which can cover the error. The
       error names the field, and the press handler scrolls the error into view. */
    function fieldError(panel, field, text) {
        showStatus(panel, text, true);
        element(field).setAttribute('aria-invalid', 'true');
        if (window.matchMedia('(pointer: fine)').matches) element(field).focus({ preventScroll: true });
        return undefined;
    }

    /* Number() alone also accepts forms such as 0x10 and 1e1. */
    function decimalNumber(text) {
        return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(text) ? Number(text) : NaN;
    }

    /* Returns the Remote code's 6 digits, or null when the field is blank. A code that is not
       6 digits stops the command, because sending it without a code would look the same
       on this page as sending it with one. */
    function readCode(panel) {
        const text = element('x8-code').value.trim();
        if (text === '') return null;
        const digits = window.X8Remote.codeDigits(text);
        if (digits === null) {
            setDeviceEditor(true);
            return fieldError(panel, 'x8-code', TEXT.codeInvalid);
        }
        return digits;
    }

    /* Beside the code field at all times: whether commands go with the code. */
    function showCodeState() {
        const text = element('x8-code').value.trim();
        const digits = window.X8Remote.codeDigits(text);
        /* The X8 Bluetooth tab marks the row while the connected X8 waits for its code
           (data-needed), and with the code that the X8 refused (data-refused). The code is
           then not optional, an empty field says where the code is, and the refused code is wrong. */
        const row = element('x8-code-row');
        const needed = row.dataset.needed === 'true';
        const state = needed && digits !== null && digits === row.dataset.refused ? 'wrong'
            : text === '' ? (needed ? 'empty' : 'unused') : digits === null ? 'short' : 'in-use';
        element('x8-code-label').textContent = needed ? TEXT.codeLabelNeeded : TEXT.codeLabel;
        element('x8-code-row').dataset.state = state;
        element('x8-code-row').querySelector('svg').toggleAttribute('hidden', state !== 'in-use');
        element('x8-code-state-name').textContent = state === 'unused' ? TEXT.codeUnused : state === 'empty' ? '' : state === 'short' ? TEXT.codeShort
            : state === 'wrong' ? TEXT.codeWrong : TEXT.codeInUse;
        const inUseDetail = saved.tab === 'x8bt' ? TEXT.codeInUseDetailBluetooth : TEXT.codeInUseDetail;
        element('x8-code-state-detail').textContent = state === 'in-use' ? inUseDetail : state === 'unused' ? TEXT.codeUnusedDetail
            : state === 'empty' ? TEXT.codeEmptyDetail : '';
    }

    /* Above the command buttons while a code is in use. The digits show only in the open
       editor, so that they are not on screen while the page is used near other people.
       The line follows the field when the
       field is left, not at each key, so the buttons do not move while the code is typed. */
    function showCodeBanner() {
        const digits = window.X8Remote.codeDigits(element('x8-code').value.trim());
        element('x8-code-banner').hidden = digits === null;
        element('x8-code-banner-text').textContent = TEXT.codeBanner;
    }

    /* Returns { latitude, longitude }, both null when the field is blank. The field has
       both numbers, so that a location can be copied to and from maps and notes in one go.
       A space between the numbers is accepted as well as a comma. */
    function readLocation(panel, field) {
        const text = element(field).value.trim();
        if (text === '') return { latitude: null, longitude: null };
        const parts = text.split(/\s*,\s*|\s+/);
        const latitude = decimalNumber(parts[0]);
        const longitude = decimalNumber(parts[1] || '');
        if (parts.length !== 2 || Number.isNaN(latitude) || Number.isNaN(longitude)) return fieldError(panel, field, TEXT.locationInvalid);
        if (!(Math.abs(latitude) <= 90)) return fieldError(panel, field, TEXT.latitudeInvalid);
        if (!(Math.abs(longitude) <= 180)) return fieldError(panel, field, TEXT.longitudeInvalid);
        return { latitude: latitude, longitude: longitude };
    }

    function locationText(coords) {
        return coords.latitude.toFixed(6) + ', ' + coords.longitude.toFixed(6);
    }

    /* Returns 8 byte values in the order typed, which is the order AudioMoth
       prints them: the connector sends them last byte first. Null when blank. */
    function readDeploymentId(panel) {
        const text = element('am-id').value.trim();
        if (text === '') return null;
        if (text.length !== 16) {
            const count = text.length === 1 ? '1 character' : text.length + ' characters';
            return fieldError(panel, 'am-id', 'Deployment ID wrong length: ' + count + '. Enter exactly 16 hexadecimal digits.');
        }
        if (!/^[0-9a-fA-F]+$/.test(text)) return fieldError(panel, 'am-id', TEXT.idNotHex);
        const bytes = [];
        for (let i = 0; i < 16; i += 2) bytes.push(parseInt(text.slice(i, i + 2), 16));
        return bytes;
    }

    function sendAudiomoth() {
        const panel = panels.audiomoth;
        const location = readLocation(panel, 'am-loc');
        if (location === undefined) return;
        const id = readDeploymentId(panel);
        if (id === undefined) return;
        startChimes(panel, element('am-clock-set').checked, function (connector, now, done) {
            if (id) connector.playTimeAndDeploymentID(now, null, location.latitude, location.longitude, id, done);
            else connector.playTime(now, null, location.latitude, location.longitude, done);
        });
    }

    /* Chirp, for the PippyG tab */

    function readPippygSettings(panel) {
        const idText = element('pg-id').value.trim();
        if (!/^\d+$/.test(idText) || Number(idText) > 255) return fieldError(panel, 'pg-id', TEXT.deviceIdInvalid);
        const location = readLocation(panel, 'pg-loc');
        if (location === undefined) return undefined;
        const wake = Number(element('pg-wake').value);
        const sleep = Number(element('pg-sleep').value);
        const mode = Number(element('pg-mode').value);
        return {
            deviceId: Number(idText),
            latitude: location.latitude,
            longitude: location.longitude,
            wakeHour: Math.floor(wake / 60),
            wakeQuarter: (wake % 60) / 15,
            sleepHour: Math.floor(sleep / 60),
            sleepQuarter: (sleep % 60) / 15,
            recordingLengthCode: Number(element('pg-length').value),
            triggerCode: Number(element('pg-trigger').value),
            birdMode: mode === 0 ? 0 : 1,
            birdModeSelect: mode === 0 ? 0 : mode - 1,
            suppressInterference: element('pg-noise').checked
        };
    }

    function sendPippyg() {
        const panel = panels.pippyg;
        const settings = readPippygSettings(panel);
        if (settings === undefined) return;
        if (!RealAudioContext) {
            showStatus(panel, TEXT.noAudio, true);
            return;
        }
        panel.button.disabled = true;
        showStatus(panel, TEXT.chirpWaiting);
        startRun(panel, function (thisRun) {
            const now = new Date();
            const chirpTime = nextChimeTime(now);
            const wait = (chirpTime.getTime() - now.getTime()) / 1000;
            settings.epochSeconds = window.PippygChirp.localEpoch(chirpTime);
            const samples = window.PippygChirp.chirpSamples(settings);
            const buffer = thisRun.context.createBuffer(1, samples.length, window.PippygChirp.SAMPLE_RATE);
            buffer.getChannelData(0).set(samples);
            const source = thisRun.context.createBufferSource();
            source.buffer = buffer;
            source.connect(thisRun.context.destination);
            source.onended = function () {
                if (run !== thisRun) return;
                chirpPlayed = true;
                finish(thisRun, function () {
                    showStatus(panel, 'Chirp played, with local time ' + dateText(chirpTime) + ' ' + timeText(chirpTime) + '. ' + TEXT.chirpMisread);
                });
            };
            thisRun.endTimer = setTimeout(function () { failRun(thisRun); }, (wait * 1000) + CHIME_END_TIMEOUT_MS);
            /* The audio clock starts the chirp on the second more exactly than a timer. */
            source.start(thisRun.context.currentTime + wait);
        }, window.PippygChirp.SAMPLE_RATE);
    }

    /* The result of the PippyG's wake, sleep and mode settings */

    function awakeText() {
        const wake = Number(element('pg-wake').value);
        const sleep = Number(element('pg-sleep').value);
        const extraHours = BIRD_EXTRA_HOURS[Number(element('pg-mode').value)];
        const span = (sleep - wake + MINUTES_PER_DAY) % MINUTES_PER_DAY;
        if (extraHours === 0) {
            if (span === 0) return 'PippyG awake all the time.';
            const overnight = wake > sleep ? ', overnight' : '';
            return 'PippyG awake ' + durationText(span) + ' a day' + overnight + ': ' + clockText(wake) + ' to ' + clockText(sleep) + '.';
        }
        if (span === 0) return 'Not checked: Bird + ' + extraHours + ' hours when Wake Time equals Sleep Time.';
        const blocks = birdBlocks(wake, sleep, extraHours * 60);
        const minutes = blocks.reduce(function (total, block) {
            return total + (block[1] - block[0] + MINUTES_PER_DAY) % MINUTES_PER_DAY;
        }, 0);
        const times = blocks.map(function (block) { return clockText(block[0]) + ' to ' + clockText(block[1]); });
        return 'PippyG awake ' + durationText(minutes) + ' a day at 48 kHz: ' + times.join(' and ') + '.';
    }

    /* The blocks of a Bird + N setting, as [start, end] in minutes since midnight. Firmware 8
       and 10 compare the time of day with plain wake + extra and sleep - extra, which do not
       wrap at midnight. So a block that reaches midnight stops there. Blocks that touch
       become one block, which can run past midnight. */
    function birdBlocks(wake, sleep, extra) {
        const first = [wake, Math.min(wake + extra, MINUTES_PER_DAY)];
        const second = [Math.max(sleep - extra, 0), sleep];
        const overnight = wake > sleep;
        const joined = overnight ? first[1] === MINUTES_PER_DAY && second[0] === 0 : first[1] >= second[0];
        if (joined) return [[wake, sleep]];
        return [first, second].filter(function (block) { return block[1] > block[0]; });
    }

    function showPippygChoices() {
        const bird = Number(element('pg-mode').value) !== 0;
        element('pg-trigger-top').textContent = bird ? 'Continuous' : 'Very high';
        element('pg-trigger-note').textContent = bird ? '' : TEXT.triggerVeryHighFirmware8;
        const seconds = bird ? LENGTH_S_BIRD : LENGTH_S_BAT;
        Array.from(element('pg-length').options).forEach(function (option, code) {
            option.textContent = seconds[code] + ' s (' + LENGTH_MB[code] + ' MB)';
        });
        element('pg-awake').textContent = awakeText();
    }

    function savePippygChoices() {
        saved.pippyg = {
            mode: element('pg-mode').value,
            trigger: element('pg-trigger').value,
            wake: element('pg-wake').value,
            sleep: element('pg-sleep').value,
            id: element('pg-id').value,
            length: element('pg-length').value,
            noise: element('pg-noise').checked
        };
        save();
    }

    /* A saved value that is not one of the options would leave the select blank. */
    function setSelect(id, value, fallback) {
        element(id).value = value;
        if (element(id).selectedIndex < 0) element(id).value = fallback;
    }

    function setUpPippygFields() {
        ['pg-wake', 'pg-sleep'].forEach(function (id) {
            const select = element(id);
            for (let minutes = 0; minutes < MINUTES_PER_DAY; minutes += 15) {
                select.add(new Option(clockText(minutes), String(minutes)));
            }
        });
        const choices = saved.pippyg || {};
        setSelect('pg-mode', choices.mode, '0');
        setSelect('pg-trigger', choices.trigger, String(DEFAULT_TRIGGER_CODE));
        setSelect('pg-wake', choices.wake, String(DEFAULT_WAKE_MINUTES));
        setSelect('pg-sleep', choices.sleep, String(DEFAULT_SLEEP_MINUTES));
        element('pg-id').value = choices.id || '0';
        setSelect('pg-length', choices.length, '0');
        element('pg-noise').checked = Boolean(choices.noise);
        showPippygChoices();
        ['pg-mode', 'pg-trigger', 'pg-wake', 'pg-sleep', 'pg-id', 'pg-length', 'pg-noise'].forEach(function (id) {
            element(id).addEventListener('change', function () {
                showPippygChoices();
                savePippygChoices();
            });
        });
        ['pg-id', 'pg-loc'].forEach(function (id) {
            element(id).addEventListener('input', function () {
                if (panels.pippyg.status.classList.contains('error')) showIdle(panels.pippyg);
            });
        });
    }

    /* Filling in fields from the phone */

    /* The send button stays off until the lookup ends, because a chime or chirp sent now
       would leave out the location that the field is about to show. `found` and `failed`,
       if given, are called when the lookup ends. */
    function useLocation(panel, locateButton, field, found, failed) {
        /* The status line can be far below this button, off the screen. */
        function showLocationError(text) {
            showStatus(panel, text, true);
            panel.status.scrollIntoView({ block: 'nearest' });
            if (failed) failed();
        }
        if (!window.isSecureContext) {
            showLocationError(TEXT.locationInsecure);
            return;
        }
        if (!navigator.geolocation) {
            showLocationError(TEXT.locationNotFound);
            return;
        }
        showIdle(panel);
        /* The lookup unlocks the same controls that it locked. The X8 tabs' location field
           moves with the selected tab, so it may be in another panel when the lookup ends. */
        const locked = Array.from(panel.section.querySelectorAll('input, select, .plain:not(.run)')).filter(function (control) { return !control.disabled; });
        locked.forEach(function (control) { control.disabled = true; });
        panel.button.disabled = true;
        const buttonLabel = locateButton.textContent;
        locateButton.textContent = TEXT.locating;
        let lookupOver = false;
        function endLookup(showResult) {
            if (lookupOver) return;
            lookupOver = true;
            clearTimeout(lookupTimer);
            locked.forEach(function (control) { control.disabled = false; });
            panel.button.disabled = false;
            locateButton.textContent = buttonLabel;
            showResult();
        }
        const lookupTimer = setTimeout(function () {
            endLookup(function () { showLocationError(TEXT.locationNotFound); });
        }, LOCATION_WAIT_MS);
        navigator.geolocation.getCurrentPosition(function (position) {
            endLookup(function () {
                element(field).value = locationText(position.coords);
                element(field).dispatchEvent(new Event('input'));
                showIdle(panel);
                if (found) found(position);
            });
        }, function (error) {
            endLookup(function () {
                showLocationError(error.code === error.PERMISSION_DENIED ? TEXT.locationRefused : TEXT.locationNotFound);
            });
        }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
    }

    /* Clear location empties the field. The input event lets each tab's own
       listeners update its status line, as typing would. */
    function setUpClearLocation(prefix) {
        const field = element(prefix + '-loc');
        const clear = element(prefix + '-clear');
        function showClear() {
            clear.hidden = field.value.trim() === '';
        }
        field.addEventListener('input', showClear);
        clear.addEventListener('click', function () {
            field.value = '';
            field.dispatchEvent(new Event('input'));
        });
        showClear();
    }

    /* The X8 tab sends many commands in a visit, each with the location. A location taken
       from this device is updated from it in the way chosen under Update location:
       Continuously (while the page is open, and again at a command, because a phone that was
       asleep gives no updates), At each command, or Locked. Continuously keeps the device's
       GPS on, so its locations are the most accurate and it uses the most battery. A typed
       location stays as typed, and has no choice. */
    const followedLocation = {
        /* Set by setUpFollowLocation. `refresh` asks for a new location at a command's press.
           It returns a promise that ends when the answer has come, or at once when no new
           location is needed; the X8 Bluetooth tab waits for it. `latest` gives the location to send, its accuracy in metres as GUANO takes it (null
           for a typed location), and a note for the status line when this device gave no
           location in time. */
        refresh: function () { return Promise.resolve(); },
        latest: function (location) { return { latitude: location.latitude, longitude: location.longitude, accuracy: null, note: '' }; }
    };
    /* A location older than this is asked for again at a press, and noted if it is sent. */
    const LOCATION_FRESH_MS = 15000;

    /* `currentPanel()` gives the panel of the tab that the location's fields are in now. */
    function setUpFollowLocation(currentPanel) {
        const field = element('x8-loc');
        const locate = element('x8-locate');
        const choices = Array.from(document.querySelectorAll('input[name="x8-loc-mode"]'));
        const updating = function (value) { return value === 'follow' || value === 'send'; };
        /* 'follow', 'send' or 'locked' for a location from this device; null with none, or
           with a typed one. */
        let mode = null;
        /* The way of updating last chosen, for the next location taken from this device. */
        let preferred = updating(saved.x8LocationMode) ? saved.x8LocationMode : 'follow';
        let watch = null;
        let fixAt = 0;
        let accuracy = null;
        let setting = false;
        function show() {
            locate.hidden = mode !== null;
            element('x8-loc-mode').hidden = mode === null;
            element('x8-send-accuracy-row').hidden = mode === null;
            choices.forEach(function (choice) { choice.checked = choice.value === mode; });
            const known = mode !== null && accuracy !== null && field.value.trim() !== '';
            element('x8-loc-accuracy').hidden = !known;
            if (known) element('x8-loc-accuracy').textContent = TEXT.locationAccuracy(accuracy);
        }
        function showFix(position) {
            /* Not while the field is being typed in. */
            if (document.activeElement === field) return;
            fixAt = Date.now();
            accuracy = position.coords.accuracy;
            setting = true;
            field.value = locationText(position.coords);
            field.dispatchEvent(new Event('input'));
            setting = false;
        }
        /* The choice is kept for the next visit and for the next location taken from this
           device. Locked and typed locations are not, because the location is not saved. */
        function setMode(next) {
            mode = next;
            if (updating(mode)) saved.x8LocationMode = preferred = mode;
            else if (mode === null) delete saved.x8LocationMode;
            save();
            if (mode === 'follow' && watch === null) {
                watch = navigator.geolocation.watchPosition(showFix, function (error) {
                    /* A lookup that fails keeps the last location. Updating ends only when
                       permission is taken away. */
                    if (error.code === error.PERMISSION_DENIED) setMode(field.value.trim() === '' ? null : 'locked');
                }, { enableHighAccuracy: true, maximumAge: 10000 });
            } else if (mode !== 'follow' && watch !== null) {
                navigator.geolocation.clearWatch(watch);
                watch = null;
            }
            show();
        }
        function lookUp(next) {
            useLocation(currentPanel(), locate, 'x8-loc', function (position) {
                fixAt = Date.now();
                accuracy = position.coords.accuracy;
                setMode(next);
            }, show);
        }
        field.addEventListener('input', function () {
            /* Typing and Clear location both end updating. */
            if (setting) show();
            else setMode(null);
        });
        locate.addEventListener('click', function () {
            lookUp(preferred);
        });
        choices.forEach(function (choice) {
            choice.addEventListener('change', function () {
                /* Leaving Locked takes this device's location now. */
                if (mode === 'locked' && updating(choice.value)) lookUp(choice.value);
                else setMode(choice.value);
            });
        });
        followedLocation.refresh = function () {
            if (!updating(mode) || Date.now() - fixAt < LOCATION_FRESH_MS) return Promise.resolve();
            /* The chime is built about 2 s after the press and takes the location shown then.
               A later answer still updates the field for the next command. */
            return new Promise(function (resolve) {
                navigator.geolocation.getCurrentPosition(function (position) {
                    showFix(position);
                    resolve();
                }, resolve, { enableHighAccuracy: true, timeout: 15000, maximumAge: LOCATION_FRESH_MS });
            });
        };
        followedLocation.latest = function (location) {
            /* The browser gives the radius that 95% of readings are within. GUANO's Loc Accuracy
               is the radius for 68%, which GUANO takes as half of it. */
            const sent = mode !== null && accuracy !== null ? accuracy / 2 : null;
            if (!updating(mode)) return { latitude: location.latitude, longitude: location.longitude, accuracy: location.latitude === null ? null : sent, note: '' };
            const parts = field.value.split(',').map(Number);
            const read = parts.length === 2 && parts.every(Number.isFinite) && field.value.trim() !== '';
            const old = Date.now() - fixAt >= LOCATION_FRESH_MS;
            return {
                latitude: read ? parts[0] : location.latitude,
                longitude: read ? parts[1] : location.longitude,
                accuracy: read ? sent : null,
                note: !read ? TEXT.locationNone : old ? TEXT.locationOld(new Date(fixAt).toLocaleTimeString()) : ''
            };
        };
        const sendAccuracy = element('x8-send-accuracy');
        sendAccuracy.checked = saved.x8SendAccuracy === true;
        sendAccuracy.addEventListener('change', function () {
            saved.x8SendAccuracy = sendAccuracy.checked;
            save();
        });
        /* A browser can put back the field's text when the page is loaded again. That
           location is from an earlier visit, so it is not kept. */
        if (updating(saved.x8LocationMode)) field.value = '';
        show();
        /* On the next visit the field is blank and the choice is as it was left. The browser
           may want to ask for permission, which it does at the first command's press;
           Continuously starts now where permission is already given. */
        if (updating(saved.x8LocationMode) && navigator.geolocation) {
            if (saved.x8LocationMode === 'send') setMode('send');
            else if (navigator.permissions) {
                navigator.permissions.query({ name: 'geolocation' }).then(function (permission) {
                    if (mode === null && field.value.trim() === '') setMode(permission.state === 'granted' ? 'follow' : 'send');
                }).catch(function () {});
            }
        }
    }

    function useRandomId() {
        const bytes = crypto.getRandomValues(new Uint8Array(8));
        element('am-id').value = Array.from(bytes, function (byte) { return pad(byte.toString(16)); }).join('').toUpperCase();
        showIdle(panels.audiomoth);
    }

    /* Tabs */

    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));

    function selectTab(name, moveFocus) {
        /* The heading names how the selected tab reaches the recorder. */
        element('setup-by').textContent = name === 'x8bt' ? 'Bluetooth' : 'sound';
        if (run) stopRun();
        tabs.forEach(function (tab) {
            const selected = tab.dataset.tab === name;
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
            element('panel-' + tab.dataset.tab).hidden = !selected;
            if (selected && moveFocus) tab.focus();
        });
        /* The two X8 tabs have the same remembered X8s (with the Remote code), Headphones while
           recording choice and location field. Each is one element, which moves to the
           selected tab's place for it. */
        document.querySelectorAll('[data-shared]').forEach(function (block) {
            const slot = element('panel-' + name).querySelector('[data-slot="' + block.dataset.shared + '"]');
            if (slot && block.parentNode !== slot) slot.append(block);
        });
        saved.tab = name;
        save();
        /* The Remote code's line says when the code is sent, which differs between the two tabs.
           Add an X8 is only on the Tascam X8 tab. */
        showCodeState();
        showDevices();
        try {
            history.replaceState(null, '', '#' + name);
        } catch (error) {
            /* Some embedded views refuse this. The tab still changes. */
        }
    }

    function stopRun() {
        const thisRun = run;
        finish(thisRun, function () {
            /* Only a tab change can stop a chirp, and the PippyG tab then starts over. */
            if (thisRun.panel === panels.pippyg) showIdle(panels.pippyg);
            else if (thisRun.panel.remote) showStatus(thisRun.panel, TEXT.remoteCancelled(thisRun.panel.name));
            else showStatus(thisRun.panel, thisRun.count === 0 ? TEXT.stoppedEarly : 'Stopped after ' + chimes(thisRun.count) + '.');
        });
    }

    tabs.forEach(function (tab, index) {
        tab.addEventListener('click', function () {
            /* Tapping the selected tab must not stop a run. */
            if (tab.getAttribute('aria-selected') !== 'true') selectTab(tab.dataset.tab, false);
        });
        tab.addEventListener('keydown', function (event) {
            const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
            if (step === 0) return;
            event.preventDefault();
            selectTab(tabs[(index + step + tabs.length) % tabs.length].dataset.tab, true);
        });
    });

    /* Start-up */

    setUpPippygFields();
    element('am-clock-set').checked = Boolean(saved.audiomothClockSet);

    Object.values(panels).forEach(function (panel) {
        panel.button.textContent = panel.sendLabel();
        showIdle(panel);
        panel.button.addEventListener('click', function () {
            if (run) stopRun();
            else panel.send();
            /* The button may be stuck above the status line, far down the page. */
            panel.status.scrollIntoView({ block: 'nearest' });
        });
    });

    /* Another command button stops what is playing and plays its own. */
    remotePanels.forEach(function (panel) {
        panel.button.textContent = panel.sendLabel();
        panel.button.addEventListener('click', function () {
            const pressedAgain = run && run.panel === panel;
            if (run) stopRun();
            if (!pressedAgain) panel.send();
            panel.status.scrollIntoView({ block: 'nearest' });
        });
    });
    showIdle(remotePanels[0]);
    document.querySelectorAll('input[name="x8-mute"]').forEach(function (choice) {
        choice.checked = choice.value === String(saved.x8Mute || 0);
        choice.addEventListener('change', function () {
            saved.x8Mute = muteChoice();
            save();
        });
    });
    /* The X8s this browser remembers (x8_devices.js). The editor, opened by Edit, has the
       selected X8's name, Remote code and Bluetooth device. With no X8 remembered, Add an X8
       makes one and opens its editor; connecting by Bluetooth also adds the X8. */
    let deviceStorage = null;
    try {
        deviceStorage = window.localStorage;
    } catch (error) {
        /* Some private windows refuse even to name it. */
    }
    const devices = window.X8Devices.open(deviceStorage, saved.x8Code);
    if (saved.x8Code !== undefined) {
        delete saved.x8Code;
        save();
    }

    function showDevices() {
        const list = devices.list();
        const selected = devices.selected();
        const picker = element('x8-device');
        element('x8-device-row').hidden = list.length === 0;
        /* On the X8 Bluetooth tab, Connect to X8 is what adds the first X8. */
        element('x8-device-add').hidden = list.length > 0 || saved.tab === 'x8bt';
        /* The options are written again only when they differ, so an open menu stays open. */
        const wanted = list.map(function (device) { return [String(device.id), device.name]; }).concat([['add', TEXT.deviceAdd]]);
        const shown = Array.from(picker.options, function (option) { return [option.value, option.textContent]; });
        if (JSON.stringify(wanted) !== JSON.stringify(shown)) {
            picker.replaceChildren.apply(picker, wanted.map(function (pair) { return new Option(pair[1], pair[0]); }));
        }
        picker.value = selected ? String(selected.id) : 'add';
        if (!selected) setDeviceEditor(false);
        const name = element('x8-device-name');
        if (selected && document.activeElement !== name) name.value = selected.name;
        if (selected) {
            const known = selected.bluetoothId !== null;
            element('x8-device-bluetooth').textContent = !known ? TEXT.bluetoothNone : selected.bluetoothName || TEXT.bluetoothUnnamed;
            element('x8-device-bluetooth-id').textContent = known ? TEXT.bluetoothId(selected.bluetoothId) : '';
        }
        /* Not while the code is being typed: the field's own text is what was stored. */
        const code = element('x8-code');
        const text = selected ? selected.code : '';
        if (document.activeElement !== code && code.value.trim() !== text) {
            code.value = text;
            showCodeState();
            showCodeBanner();
            if (!run && remotePanels[0].status.classList.contains('error')) showIdle(remotePanels[0]);
        }
    }

    /* Called after the editor opens or closes. */
    const editorListeners = [];

    function setDeviceEditor(open) {
        element('x8-device-editor').hidden = !open;
        element('x8-device-edit').textContent = open ? TEXT.deviceDone : TEXT.deviceEdit;
        element('x8-device-edit').setAttribute('aria-expanded', String(open));
        editorListeners.forEach(function (listener) { listener(); });
    }

    /* A new X8 opens with its name ready to type over. */
    function addDevice() {
        devices.add();
        setDeviceEditor(true);
        element('x8-device-name').value = devices.selected().name;
        element('x8-device-name').select();
    }

    devices.onChange(showDevices);
    element('x8-device').addEventListener('change', function () {
        if (element('x8-device').value !== 'add') {
            devices.select(Number(element('x8-device').value));
            return;
        }
        addDevice();
    });
    element('x8-device-add').addEventListener('click', addDevice);
    element('x8-device-edit').addEventListener('click', function () {
        setDeviceEditor(element('x8-device-editor').hidden);
    });
    element('x8-device-name').addEventListener('input', function () {
        if (devices.selected()) devices.rename(devices.selected().id, element('x8-device-name').value);
    });
    /* A name left empty goes back to the name the X8 has. */
    element('x8-device-name').addEventListener('change', showDevices);
    element('x8-device-forget').addEventListener('click', function () {
        if (!devices.selected()) return;
        setDeviceEditor(false);
        devices.forget(devices.selected().id);
    });
    setDeviceEditor(false);
    showDevices();
    showCodeState();
    showCodeBanner();
    element('x8-code').addEventListener('change', function () {
        showCodeBanner();
    });
    element('x8-code').addEventListener('input', function () {
        showCodeState();
        if (devices.selected()) devices.setCode(devices.selected().id, element('x8-code').value.trim());
    });
    ['x8-code', 'x8-loc'].forEach(function (id) {
        element(id).addEventListener('input', function () {
            if (!run && remotePanels[0].status.classList.contains('error')) showIdle(remotePanels[0]);
        });
    });

    element('am-clock-set').addEventListener('change', function () {
        saved.audiomothClockSet = element('am-clock-set').checked;
        save();
        if (!run) panels.audiomoth.button.textContent = panels.audiomoth.sendLabel();
    });
    ['am-loc', 'am-id'].forEach(function (id) {
        element(id).addEventListener('input', function () {
            if (!run) showIdle(panels.audiomoth);
        });
    });
    element('am-locate').addEventListener('click', function () { useLocation(panels.audiomoth, element('am-locate'), 'am-loc'); });
    element('pg-locate').addEventListener('click', function () { useLocation(panels.pippyg, element('pg-locate'), 'pg-loc'); });
    element('am-random').addEventListener('click', useRandomId);
    ['x8', 'am', 'pg'].forEach(setUpClearLocation);
    const bluetoothPanel = window.X8BluetoothTab.setUp({
        readLocation: readLocation, followedLocation: followedLocation, muteChoice: muteChoice, showStatus: showStatus,
        showCodeState: showCodeState,
        devices: devices,
        editor: {
            isOpen: function () { return !element('x8-device-editor').hidden; },
            set: setDeviceEditor,
            onChange: function (listener) { editorListeners.push(listener); }
        }
    });
    setUpFollowLocation(function () { return saved.tab === 'x8bt' ? bluetoothPanel : remotePanels[0]; });
    /* A location error on the X8 Bluetooth tab goes when the field changes. */
    element('x8-loc').addEventListener('input', function () {
        if (saved.tab === 'x8bt' && element('x8-loc').hasAttribute('aria-invalid')) showStatus(bluetoothPanel, '');
    });

    showClock();
    const isPanel = function (name) { return tabs.some(function (tab) { return tab.dataset.tab === name; }); };
    /* The X8's QR code holds #x8, or #x8-493817 while the X8's Remote code switch is on,
       where the digits are the X8's code; capitals too, in case a reader changes the case.
       The code goes to a remembered X8: the one that already has this code is selected; or
       the selected X8 takes it, if it has no code; or a new X8 is added with it. The code
       leaves the address, so that a copied link does not give it away. Returns the tab the
       address names. */
    function linkedTab() {
        const linked = location.hash.slice(1).toLowerCase();
        const coded = /^x8-(\d{6})$/.exec(linked);
        if (!coded) return linked;
        element('x8-code').blur();
        devices.takeScannedCode(codeText(coded[1]));
        showDevices();
        return 'x8';
    }
    const linked = linkedTab();
    selectTab(isPanel(linked) ? linked : isPanel(saved.tab) ? saved.tab : 'x8', false);
    /* A scan while the page is already open changes the address without loading the page. */
    window.addEventListener('hashchange', function () {
        const tab = linkedTab();
        if (isPanel(tab)) selectTab(tab, false);
    });
}());
