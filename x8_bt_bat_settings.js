'use strict';

/* BAT DETECTOR's own settings on the X8 Bluetooth tab, and its CPU test. Bat firmware B303 and
   later answers these (x8_bt.js: BAT_SETTINGS, batSettings, setBatSetting, cpuTest, readMemory).

   The settings are in the X8's own pages, with the X8's names and the line the X8 shows under
   each. The listening mode's tuning is beside the Listening mode buttons, and shows only the
   control of the mode in use.

   As in x8_bt_settings.js, a control shows the X8's own value: a press asks for the change, and
   the control moves when the X8 answers. The X8 answers a change with every setting's value. It
   does not send a change made on its own screen, so x8_bt_tab.js calls poll() with its regular
   status requests. The X8 keeps one change at a time, so changes wait here for their turn, and a
   newer value of the same setting replaces one that is still waiting. That lets a slider tune
   while it is dragged.

   The CPU test runs on the X8. While it runs, the page asks for its progress seldom, and
   x8_bt_tab.js sends nothing else and turns off detections and the waterfall, because the link
   uses CPU time too.

   The Mute while recording switch is shown twice: with the Sound page's switches, and beside
   Record as Headphones while recording, Muted or Playing. Both show the X8's value.

   Favourites are named sets of these settings that the browser keeps (x8_favourites.js).
   They are listed above the X8's pages. A press on one shows what Apply would change, as
   the setting, its value now and the favourite's value. Apply sends one setting at a time
   and waits for the X8's answer to each, and Undo then sets the old values again. A
   favourite has every setting that the X8 could be set to when it was saved. The Remote
   code switch is never in one, because only the X8 itself changes it.

   x8_bt_tab.js calls X8BluetoothBatSettings.setUp once. */
(function () {
    const B = window.X8Bluetooth;
    const N = B.BAT_SETTING;

    /* Each switch: its number, the X8's name for it, and the X8's line for off and for on. */
    const SWITCHES = {
        Sound: [
            [N.MUTE_WHILE_RECORDING, 'Mute while recording', 'Sound keeps playing while recording', 'No sound plays while recording. Uses less CPU'],
            [N.SPEAKER, 'Speaker', 'Sound plays through headphones only', 'Plays when no headphones are plugged in'],
            [N.MONO, 'Mono', 'Each ear hears its own input in HET, COMB and 1:1', 'Both ears hear the two inputs averaged (mono)'],
            [N.OLDER_COMB, 'Older COMB (3 frequencies)', 'COMB covers all frequencies from Lowest bat call up', 'Tuned with the wheel. Frequencies are 30 kHz apart']
        ],
        Detect: [
            [N.MARK_BATS, 'Bat calls', 'Similar calls repeated several times a second'],
            [N.MARK_TONES, 'Steady tones', '150 ms or longer, like a rat’s 22 kHz alarm call'],
            [N.MARK_AUDIBLE, 'Audible sounds', 'Also loud at 2 to 12 kHz, like birds and voices'],
            [N.MARK_CLICKS, 'Clicks and rustles', 'Such as handling noise']
        ],
        Record: [
            [N.MIX_FILE, 'MIX file', 'Overrides REC READY: no MIX file for BAT DETECTOR', 'MIX file is saved when MASTER REC READY is on in MANUAL'],
            [N.GUANO, 'GUANO metadata', 'No GUANO metadata. WAV files are stock X8 files', 'Each WAV file gets start time, recorder model, location'],
            [N.PAUSE_WITH_REC, 'Pause with REC', 'REC is ignored during a take, so takes have no gaps', 'REC pauses and resumes a take, with a MARK per pause'],
            [N.LONG_PRE_REC, 'Longer PRE REC', 'PRE REC keeps 2 s, as in TASCAM\u2019s own apps', 'PRE REC keeps up to 8 s, or 2 s while the MIX file is saved'],
            [N.BATTERIES_ON_WEAK_USB, 'Run from batteries on weak USB', 'A USB supply under 1.5 A can turn on POWER SAVE MODE', 'The X8 runs on its batteries, unless they are low'],
            [N.FASTER_RETURN, 'Faster return to high gain', 'High gain returns as on a stock X8', 'High gain returns 4 times sooner at 192 kHz'],
            [N.LATER_LOW_GAIN, 'High gain up to -1 dBFS', 'Low gain starts at -3 dBFS', 'Low gain starts at -1 dBFS. More risk of clipping']
        ],
        Phone: [
            [N.PHONE_REMOTE, 'Phone remote (experimental)', 'The X8 ignores chimes from the phone. Bluetooth still works', 'Phone chimes set the clock, start or stop recording, and change the listening mode'],
            [N.CLOCK_FROM_CHIMES, 'Set clock from all chimes', 'Only the phone’s “Set X8 clock” sets the clock', 'Start, Stop and mode chimes also set the clock'],
            [N.REMOTE_CODE, 'Remote code', 'The X8 obeys commands from any phone', 'Phone commands need a code']
        ],
        Tests: [
            [N.BACKLIGHT_OFF, 'Backlight off when dimmed', 'Backlight dims but stays faintly lit', 'Backlight turns off after dimming. A touch lights it'],
            [N.DEBUG_INFO, 'Debug info', 'CPU and input figures are hidden', 'CPU and input figures are shown on the main screen'],
            [N.FREEZE_SCREEN, 'Freeze the screen', 'Screen is redrawn up to 10 times a second', 'Redrawn only after a touch, button press or wheel turn']
        ]
    };

    const TEXT = {
        heading: 'Bat settings',
        /* The two choices beside Record, for the Mute while recording switch: on, then off. */
        headphones: 'Headphones while recording',
        headphonesMuted: 'Muted',
        headphonesPlaying: 'Playing',
        none: '–',
        closed: 'Bat settings need BAT DETECTOR open on the X8.',
        testing: 'Bat settings are locked until the CPU test ends.',
        listenTo: 'Listen to',
        autoVolume: 'Auto volume',
        autoVolumes: ['Off', 'On', 'Bats only'],
        autoVolumeStates: ['Volume is set by the X8’s volume control only', 'Quiet sounds are raised and loud sounds lowered', 'Auto volume, and silent between marked sounds'],
        lowest: 'Lowest bat call, kHz',
        lowestHelp: 'Sounds peaking below this are not counted as bat calls',
        mark: 'Sounds to mark',
        codeOnX8: 'Can only be changed on the X8',
        hetTuning: 'HET tuning',
        combTuning: 'COMB tuning',
        fdDivision: 'FD: divide frequency by',
        teFactor: 'TE: slow down by',
        pitchFactor: 'PITCH: divide frequency by',
        kilohertz: function (value) { return value.toFixed(1) + ' kHz'; },
        comb: function (first) { return first + ', ' + (first + 30) + ', ' + (first + 60) + ' kHz'; },
        /* One of the 6 choices of Listen to, from the names of the inputs that are on. */
        listen: function (choice, names) {
            if (choice < 3) return ['MANUAL’s mix', 'Mix, left side', 'Mix, right side'][choice];
            if (choice === 3) return names.every(function (name) { return /^\d$/.test(name); }) ? 'Inputs ' + names.join(' and ') : 'Both inputs';
            const name = names[choice - 4];
            return /^\d$/.test(name) ? 'Input ' + name : { EL: 'EXT IN left', ER: 'EXT IN right', L: 'Left', R: 'Right' }[name] || name;
        },
        /* Favourites. */
        favourites: 'Favourites',
        favouritesEmpty: 'None saved yet. A favourite is a named copy of the current bat settings, saved on this device.',
        saveAs: 'Save as favourite',
        favouriteName: 'Favourite name',
        save: 'Save',
        cancel: 'Cancel',
        apply: 'Apply',
        rename: 'Rename',
        saveName: 'Save name',
        remove: 'Delete',
        undo: 'Undo',
        on: 'On',
        off: 'Off',
        inUse: 'in use',
        changeCount: function (count) { return count === 1 ? '1 setting differs' : count + ' settings differ'; },
        changeColumns: ['Setting', 'Now', 'Favourite'],
        same: 'The X8 already has these settings.',
        skipped: function (count) {
            return count === 1 ? 'Apply skips 1 setting: this X8 does not have it.' : 'Apply skips ' + count + ' settings: this X8 does not have them.';
        },
        /* A switch of Sounds to mark, in the list of changes. */
        markNamed: function (name) { return 'Sounds to mark: ' + name; },
        quoted: function (name) { return '\u201c' + name + '\u201d'; },
        settingCount: function (count) { return count + (count === 1 ? ' setting' : ' settings'); },
        applying: function (name, at, total) { return 'Applying ' + TEXT.quoted(name) + ': setting ' + at + ' of ' + total + '\u2026'; },
        applied: function (name, changed) { return 'Applied ' + TEXT.quoted(name) + ': ' + TEXT.settingCount(changed) + ' changed.'; },
        appliedKept: function (name, changed, total, kept) {
            return 'Applied ' + TEXT.quoted(name) + ': ' + changed + ' of ' + TEXT.settingCount(total) + ' changed. ' + kept.join(', ') + ' did not change on the X8.';
        },
        stopped: function (action, setting, why, changed, total) {
            return action + ' stopped at ' + setting + ': ' + why + '. ' + changed + ' of ' + TEXT.settingCount(total) + ' changed.';
        },
        whySilent: 'no answer from the X8',
        whyCut: 'the connection ended',
        whyRefused: function (reason) { return 'the X8 refused (' + reason + ')'; },
        undoing: function (at, total) { return 'Undoing: setting ' + at + ' of ' + total + '\u2026'; },
        undone: 'Undone. The settings are as they were before Apply.',
        undoShort: 'Undone.',
        undoNothing: 'Nothing to undo: these settings were changed again after Apply.',
        undoSince: function (changed) {
            return changed.join(', ') + (changed.length === 1 ? ' was changed again after Apply, so Undo left it alone.' : ' were changed again after Apply, so Undo left them alone.');
        },
        undoKept: function (kept) { return 'Undone, except that ' + kept.join(', ') + ' did not change on the X8.'; },
        saved: function (name) { return 'Saved ' + TEXT.quoted(name) + '.'; },
        replaced: function (name) { return 'Saved ' + TEXT.quoted(name) + '. It replaced the earlier favourite with that name.'; },
        deleted: function (name) { return 'Deleted ' + TEXT.quoted(name) + '.'; },
        restored: function (name) { return 'Restored ' + TEXT.quoted(name) + '.'; },
        restoredEarlier: function (name) { return 'Restored the earlier ' + TEXT.quoted(name) + '.'; },
        nameNeeded: 'Type a name for the favourite.',
        nameTaken: function (name) { return 'Another favourite is already named ' + TEXT.quoted(name) + '.'; },

        silent: function (name) { return name + ': no answer from the X8. Not changed.'; },
        refused: function (name, reason) { return name + ': the X8 refused (' + reason + ').'; },

        uartFix: 'UART fix',
        uartFixHelp: 'How many times bat firmware B310 has stopped a UART fault that would freeze the X8, since power-on.',
        uartFixRead: 'Read count',
        uartFixCount: function (count) { return count + (count === 1 ? ' time' : ' times') + ' since power-on'; },
        uartFixNotRead: 'Count not read. No answer from the X8.',
        uartFixNeedsCode: 'On the X8, turn on Remote code in SETTINGS, Phone tab.',
        cpuTest: 'CPU test',
        cpuTestHelp: 'Runs every listening mode with Auto volume off and on, 8 s each. Lists CPU load and lost input.',
        calls: 'Add synthetic bat calls',
        callsHelp: '10 a second. Heard in headphones. Not recorded',
        record: 'Repeat the test while recording',
        recordHelp: 'Saves a take of about 3 min to the card',
        start: 'Start test',
        stop: 'Stop test',
        starting: 'Starting the test…',
        progress: function (done, rows) {
            const minutes = (rows - done) * 8 / 60;
            return done + ' of ' + rows + ' measurements done. ' + (minutes < 1 ? 'Less than 1 min left.' : 'About ' + Math.round(minutes) + ' min left.');
        },
        notStarted: 'The test did not start. Check that BAT DETECTOR is open on the X8.',
        lostTest: 'No answer from the X8 about the test.',
        reading: function (percent) { return 'Reading the results: ' + percent + '%'; },
        notRead: 'Could not read the results. They are also in CPU_TEST.TXT on the card, once a take has ended.',
        readAgain: 'Read the results again',
        results: 'Results of the latest test',
        copy: 'Copy results',
        copied: 'Copied'
    };

    const REPLY_WAIT_MS = 2000;
    /* While the test runs: seldom, because each answer uses the X8's CPU time. */
    const TEST_EVERY_MS = 4000;
    const READ_TRIES = 3;
    /* After a test that recorded, the X8 answers nothing while the take's files close. */
    const FIRST_READ_TRIES = 10;
    /* How many times to ask for the log of a test that has ended. */
    const LOG_TRIES = 5;

    function make(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    const delay = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };

    /* `tuning` is the place for the tuning of the listening mode, and `container` the place for
       the rest. `request(bytes, match, ms)` gives the first packet that `match` accepts, or null.
       `testChanged()` is called when the CPU test starts or ends. `headphones` is the place
       beside Record for the Mute while recording switch. `x8()` gives the Bluetooth id of
       the connected X8, or null.
       Returns { packet(parsed), show(status), poll(), testing(), reset() }: `status` is the
       latest bat status, or null for an X8 without bat firmware. */
    function setUp(tuning, container, request, testChanged, headphones, x8) {
        /* The X8's values by the settings' numbers, or null before it has sent them. */
        let values = null;
        /* What the X8 offers: { switches, listen, inputs, testing }. */
        let offered = null;
        let status = null;
        let running = false;
        /* Goes up at the end of a connection, so that a wait from an earlier one can tell. */
        let session = 0;
        /* Changes not answered yet, as [number, value, done], and the one sent. `done(answer)`
           is optional, and is called with the X8's answer, or null for no answer. */
        let queue = [];
        let sent = null;
        const names = {};
        /* For the favourites' list of changes: each setting's name there where it differs
           from its control's, and how to write one of its values. */
        const tableNames = {};
        const formats = {};
        /* The favourite being applied or undone, or null: the controls are locked for it. */
        let applying = null;
        const notes = {};
        /* A second line for a setting that is shown in two places, by the setting's number. */
        const secondNotes = {};
        const draws = [];

        const open = function () { return status !== null && (status.screenOpen || status.playbackOpen); };
        const usable = function () { return open() && values !== null && offered !== null && !running && !offered.testing && applying === null; };
        const offers = function (number) { return offered !== null && (offered.switches >>> number & 1) === 1; };

        /* The value asked for and not answered, or undefined. */
        function askedFor(number) {
            const waiting = queue.find(function (change) { return change[0] === number; }) || (sent && sent[0] === number ? sent : null);
            return waiting ? waiting[1] : undefined;
        }

        function reply(type, number) {
            return function (parsed) {
                return parsed.type === type || (parsed.type === 'refused' && parsed.classByte === B.CLASS.SETTING && parsed.number === number);
            };
        }

        function ask(number, value, done) {
            note(number, '');
            queue = queue.filter(function (change) {
                if (change[0] !== number) return true;
                if (change[2]) change[2](null);
                return false;
            });
            queue.push([number, value, done]);
            draw();
            if (sent === null) sendNext();
        }

        async function sendNext() {
            const mine = session;
            while (queue.length > 0) {
                sent = queue.shift();
                const answer = await request(B.setBatSetting(sent[0], sent[1]), reply('bat-offered', B.BAT.SETTINGS), REPLY_WAIT_MS);
                if (mine !== session) return;
                const number = sent[0];
                const done = sent[2];
                sent = null;
                if (answer === null) note(number, TEXT.silent(names[number]));
                else if (answer.type === 'refused') note(number, TEXT.refused(names[number], answer.reason));
                draw();
                if (done) done(answer);
            }
        }

        function note(number, text) {
            [notes[number], secondNotes[number]].forEach(function (line) {
                if (!line) return;
                line.textContent = text;
                line.hidden = text === '';
            });
        }

        function noteFor(number, name) {
            names[number] = name;
            notes[number] = make('p', 'setting-note');
            notes[number].setAttribute('role', 'status');
            notes[number].hidden = true;
            return notes[number];
        }

        function setText(node, text) {
            if (node.textContent !== text) node.textContent = text;
        }

        /* Controls. Each returns its nodes, and adds a function to `draws`. */

        function switchRow(number, name, off, on) {
            const row = make('div', 'switch-row');
            const label = make('label', 'check');
            const input = make('input');
            input.type = 'checkbox';
            const state = make('p', 'hint');
            state.id = 'bt-bat-state-' + number;
            input.setAttribute('aria-describedby', state.id);
            label.append(input, name);
            row.append(label, state, noteFor(number, name));
            formats[number] = function (value) { return value === 1 ? TEXT.on : TEXT.off; };
            /* The press only asks: draw() puts the box back to the X8's value. */
            input.addEventListener('change', function () { ask(number, input.checked ? 1 : 0); });
            draws.push(function () {
                /* Before the X8 has answered, every switch shows, so that the page keeps its height. */
                row.hidden = offered !== null && !offers(number);
                const value = values === null ? undefined : values[number];
                input.checked = value === 1;
                input.indeterminate = value === undefined;
                input.disabled = !usable() || number === N.REMOTE_CODE;
                row.setAttribute('aria-busy', String(askedFor(number) !== undefined));
                const line = value === undefined ? TEXT.none : on !== undefined && value === 1 ? on : off;
                setText(state, number === N.REMOTE_CODE && value !== undefined ? line + '. ' + TEXT.codeOnX8 : line);
            });
            return [row];
        }

        /* A few options in a row: `options` are their names, by value. */
        function choice(number, name, options, states) {
            const field = make('fieldset', 'choice setting');
            field.dataset.count = String(options.length);
            field.append(make('legend', '', name));
            const inputs = options.map(function (option, value) {
                const label = make('label');
                const input = make('input');
                input.type = 'radio';
                input.name = 'bt-bat-setting-' + number;
                input.addEventListener('change', function () { ask(number, value); });
                label.append(input, make('span', '', option));
                field.append(label);
                return input;
            });
            const state = make('p', 'hint');
            formats[number] = function (value) { return options[value] === undefined ? String(value) : options[value]; };
            draws.push(function () {
                const value = values === null ? undefined : values[number];
                const asked = askedFor(number);
                inputs.forEach(function (input, i) {
                    input.checked = i === value;
                    input.disabled = !usable();
                    input.parentNode.classList.toggle('asked', i === asked);
                });
                field.setAttribute('aria-busy', String(asked !== undefined));
                if (states) setText(state, value === undefined ? TEXT.none : Array.isArray(states) ? states[value] : states);
            });
            return states ? [field, state, noteFor(number, name)] : [field, noteFor(number, name)];
        }

        function listenTo() {
            const number = N.LISTEN_TO;
            const row = make('label', 'setting-line');
            const select = make('select');
            row.append(make('span', 'setting-name', TEXT.listenTo), select);
            select.addEventListener('change', function () { ask(number, Number(select.value)); });
            formats[number] = function (value) { return (offered !== null && value <= 5 && TEXT.listen(value, offered.inputs)) || String(value); };
            let shown = '';
            draws.push(function () {
                const key = offered === null ? '' : offered.listen.join() + '/' + offered.inputs.join();
                if (key !== shown) {
                    shown = key;
                    select.replaceChildren();
                    if (offered !== null) offered.listen.forEach(function (at) { select.add(new Option(TEXT.listen(at, offered.inputs), String(at))); });
                }
                /* With one input on, the X8 keeps the choice for when there are two again. */
                const value = values === null ? undefined : values[number];
                const known = offered !== null && offered.listen.indexOf(value) >= 0;
                select.value = known ? String(value) : offered !== null && offered.listen.length === 1 ? String(offered.listen[0]) : '';
                select.disabled = !usable() || offered.listen.length < 2;
                select.setAttribute('aria-busy', String(askedFor(number) !== undefined));
            });
            return [row, noteFor(number, TEXT.listenTo)];
        }

        /* A tuning slider. The X8 is asked while the slider moves. `low` gives its lowest value. */
        function slider(number, name, low, high, step, format) {
            const row = make('div', 'tuning-line');
            const input = make('input');
            input.type = 'range';
            input.max = String(high);
            input.step = String(step);
            input.setAttribute('aria-label', name);
            const shown = make('span', 'slider-value');
            row.append(make('span', 'setting-name', name), shown, input);
            formats[number] = format;
            let dragging = false;
            input.addEventListener('input', function () {
                dragging = true;
                ask(number, Number(input.value));
            });
            input.addEventListener('change', function () {
                dragging = false;
                draw();
            });
            draws.push(function () {
                const value = values === null ? undefined : values[number];
                const asked = askedFor(number);
                input.disabled = !usable();
                input.min = String(low());
                if (!dragging) input.value = String(asked !== undefined ? asked : value === undefined ? low() : value);
                const text = asked !== undefined ? asked : value;
                setText(shown, text === undefined ? TEXT.none : format(text));
                shown.classList.toggle('asked', asked !== undefined);
            });
            return [row, noteFor(number, name)];
        }

        /* Headphones while recording, beside Record: the Mute while recording switch as two
           choices, Muted for on and Playing for off. The X8 applies a change at once, also
           during a take, so Playing lets the rest of a take that began muted be heard. */
        (function () {
            const number = N.MUTE_WHILE_RECORDING;
            const field = make('fieldset', 'choice setting');
            field.dataset.count = '2';
            field.append(make('legend', '', TEXT.headphones));
            const inputs = [[1, TEXT.headphonesMuted], [0, TEXT.headphonesPlaying]].map(function (option) {
                const label = make('label');
                const input = make('input');
                input.type = 'radio';
                input.name = 'bt-bat-headphones';
                input.addEventListener('change', function () { ask(number, option[0]); });
                label.append(input, make('span', '', option[1]));
                field.append(label);
                return { input: input, value: option[0] };
            });
            secondNotes[number] = make('p', 'setting-note');
            secondNotes[number].setAttribute('role', 'status');
            secondNotes[number].hidden = true;
            headphones.append(field, secondNotes[number]);
            draws.push(function () {
                const value = values === null ? undefined : values[number];
                const asked = askedFor(number);
                inputs.forEach(function (one) {
                    one.input.checked = one.value === value;
                    one.input.disabled = !usable();
                    one.input.parentNode.classList.toggle('asked', one.value === asked);
                });
                field.setAttribute('aria-busy', String(asked !== undefined));
            });
        }());

        /* The tuning of the listening mode in use. */

        const lowestKhz = function () { return B.LOWEST_BAT_CALLS[values === null ? 0 : values[N.LOWEST_BAT_CALL]]; };
        const modes = {
            1: slider(N.HET_TUNING, TEXT.hetTuning, function () { return lowestKhz() * 10; }, 950, 5, function (value) { return TEXT.kilohertz(value / 10); }),
            2: slider(N.COMB_TUNING, TEXT.combTuning, lowestKhz, 36, 1, TEXT.comb),
            3: choice(N.FD_DIVISION, TEXT.fdDivision, B.FD_DIVISIONS.map(String)),
            4: choice(N.TE_FACTOR, TEXT.teFactor, B.TE_FACTORS.map(function (factor) { return factor + '×'; })),
            5: choice(N.PITCH_FACTOR, TEXT.pitchFactor, B.PITCH_FACTORS.map(String))
        };
        const modeBoxes = {};
        Object.keys(modes).forEach(function (mode) {
            modeBoxes[mode] = make('div');
            modeBoxes[mode].append.apply(modeBoxes[mode], modes[mode]);
            tuning.append(modeBoxes[mode]);
        });
        draws.push(function () {
            Object.keys(modeBoxes).forEach(function (mode) {
                /* Only the older COMB has a tuning. */
                modeBoxes[mode].hidden = values === null || !open() || status.mode !== Number(mode) || (mode === '2' && values[N.OLDER_COMB] !== 1) ||
                    (mode === '5' && status.build < B.PITCH_FACTOR_BUILD);
            });
        });

        /* The X8's settings pages. */

        container.append(make('h3', '', TEXT.heading));
        const closedNote = make('p', 'hint');
        container.append(closedNote);
        draws.push(function () {
            const text = !open() ? TEXT.closed : running ? TEXT.testing : '';
            setText(closedNote, text);
            closedNote.hidden = text === '';
        });

        /* Favourites: above the X8's pages, because applying one is the short way to many settings. */

        let favouriteStorage = null;
        try {
            favouriteStorage = window.localStorage;
        } catch (error) {
            /* Some private windows refuse even to name it. */
        }
        const favourites = window.X8Favourites.open(favouriteStorage, window);
        /* The favourite whose changes are shown, whether its name is being edited, and whether
           the name of a new one is being typed. */
        let openId = null;
        let renaming = false;
        let naming = false;
        /* What Undo does now, or null, what it is an Undo of (sayFavourite), and for a cut-off
           Apply the X8 it was made on. */
        let undo = null;
        let undoKind = '';
        let undoX8 = null;
        /* The list's rows as drawn: { favourite, button, state, panel }. */
        let rows = [];

        const settingName = function (number) { return tableNames[number] || names[number] || String(number); };
        const valueText = function (number, value) { return value === undefined || !formats[number] ? TEXT.none : formats[number](value); };
        const settable = function (number, value) { return status !== null && B.batSettingSettable(number, value, offered, status.build); };
        /* While no bat screen is open the X8 answers nothing about its settings, so the
           values the page has may be old: nothing is compared with them or saved from them. */
        const known = function () { return values !== null && offered !== null && open(); };
        /* The X8's values as the favourites compare and save them: Listen to is the choice
           that the X8 plays (x8_bt.js: listenInEffect). */
        function comparable() {
            const copy = Object.assign({}, values);
            if (copy[N.LISTEN_TO] !== undefined) copy[N.LISTEN_TO] = B.listenInEffect(copy[N.LISTEN_TO], offered);
            return copy;
        }
        /* HET tuning and COMB tuning are not part of a favourite: they are turned often during a
           night, and the favourite would stop being marked in use each time. A favourite saved
           with them before still has them stored, and they are left out when it is compared or
           applied. */
        const NOT_IN_FAVOURITES = [N.HET_TUNING, N.COMB_TUNING];
        function favouriteValues(favourite) {
            const kept = Object.assign({}, favourite.values);
            NOT_IN_FAVOURITES.forEach(function (number) { delete kept[number]; });
            return kept;
        }
        /* What a new favourite gets: each setting's value that this X8 could be set to now. */
        function settableValues() {
            const kept = {};
            const now = comparable();
            Object.keys(N).forEach(function (key) {
                if (NOT_IN_FAVOURITES.indexOf(N[key]) >= 0) return;
                if (now[N[key]] !== undefined && settable(N[key], now[N[key]])) kept[N[key]] = now[N[key]];
            });
            return kept;
        }

        function plainButton(text, className) {
            const node = make('button', className || 'plain', text);
            node.type = 'button';
            return node;
        }
        function nameField() {
            const input = make('input');
            input.type = 'text';
            input.maxLength = window.X8Favourites.NAME_LENGTH;
            input.autocomplete = 'off';
            input.setAttribute('aria-label', TEXT.favouriteName);
            return input;
        }
        /* Enter in a name field presses its Save, and Escape its Cancel. */
        function nameKeys(input, saveButton, cancelButton) {
            input.addEventListener('keydown', function (event) {
                if (event.key === 'Enter') saveButton.click();
                else if (event.key === 'Escape') cancelButton.click();
            });
        }

        const favouriteBlock = make('div', 'favourites');
        const emptyHint = make('p', 'hint', TEXT.favouritesEmpty);
        const favouriteList = make('ul', 'file-list');
        const saveOpen = plainButton(TEXT.saveAs);
        const saveForm = make('div', 'favourite-form');
        const saveInput = nameField();
        const saveButton = plainButton(TEXT.save);
        const saveCancel = plainButton(TEXT.cancel);
        saveForm.append(saveInput, saveButton, saveCancel);
        nameKeys(saveInput, saveButton, saveCancel);
        const renameInput = nameField();
        const renameSave = plainButton(TEXT.saveName);
        const renameCancel = plainButton(TEXT.cancel);
        nameKeys(renameInput, renameSave, renameCancel);
        const favouriteStatus = make('div', 'favourite-status');
        const favouriteLine = make('p');
        favouriteLine.setAttribute('role', 'status');
        const undoButton = plainButton(TEXT.undo);
        favouriteStatus.append(favouriteLine, undoButton);
        favouriteBlock.append(make('p', 'setting-name', TEXT.favourites), emptyHint, favouriteList, saveOpen, saveForm, favouriteStatus);
        container.append(favouriteBlock);

        /* The line under the list: what the last press did, with Undo when `action` is given.
           `kind` says what the Undo is of:
             ''       a change to the list (a delete, or a save over a favourite), which
                      the X8 has no part in
             'apply'  an Apply. The line and its Undo go when the connection ends.
             'cut'    an Apply or an Undo that the end of the connection cut short. The
                      line stays, for Undo once the same X8 is connected again: `forX8`
                      is that X8's Bluetooth id. Without an id there is no Undo. */
        function sayFavourite(text, isError, action, kind, forX8) {
            setText(favouriteLine, text);
            favouriteLine.classList.toggle('error', Boolean(isError));
            undo = kind === 'cut' && !forX8 ? null : action || null;
            undoKind = undo === null ? '' : kind || '';
            undoX8 = undoKind === 'cut' ? forX8 : null;
            favouriteStatus.hidden = text === '';
            undoButton.hidden = undo === null;
        }
        undoButton.addEventListener('click', function () {
            const action = undo;
            if (action) action();
        });

        /* Sets each of `targets` ({ number, to }) in turn, each after the X8 has answered the
           one before. `progress(at, total)` is called before each. Gives
           { changed, kept, failed, unsure, cut, after }:
             changed  how many settings now have the value asked for
             kept     the numbers of those that the X8 answered and left at another value
             failed   the setting that got no answer or was refused, with the answer, or null
             unsure   the number of a setting that was sent and may or may not have been
                      changed, because no answer came and the settings could not be read
                      again, or the connection ended first; or null
             cut      true when the connection ended before the last setting was done
             after    the X8's values after the last setting that was answered */
        async function setEach(targets, progress) {
            const mine = session;
            const result = { changed: 0, kept: [], failed: null, unsure: null, cut: false, after: comparable() };
            const cutAt = function (number) {
                result.cut = true;
                result.unsure = number;
                result.failed = { number: number, answer: null };
                return result;
            };
            for (let i = 0; i < targets.length; i += 1) {
                const target = targets[i];
                const has = function () { return values !== null && comparable()[target.number] === target.to; };
                progress(i + 1, targets.length);
                const answer = await new Promise(function (resolve) { ask(target.number, target.to, resolve); });
                if (mine !== session) return cutAt(target.number);
                if (answer !== null && answer.type === 'refused') {
                    result.failed = { number: target.number, answer: answer };
                    break;
                }
                if (answer === null) {
                    /* The X8 may have changed the setting and only its answer was lost, so
                       the settings are read once more. */
                    const read = await request(B.batSettings(), reply('bat-offered', B.BAT.SETTINGS), REPLY_WAIT_MS);
                    if (mine !== session) return cutAt(target.number);
                    const answered = read !== null && read.type !== 'refused';
                    if (!answered || !has()) {
                        result.failed = { number: target.number, answer: null };
                        if (!answered) result.unsure = target.number;
                        break;
                    }
                    note(target.number, '');
                }
                /* The values come in the packet before the answer. An answer to an earlier
                   request for the settings can come first, so the value gets a moment. */
                for (let waited = 0; waited < 600 && !has(); waited += 50) {
                    await delay(50);
                    if (mine !== session) return cutAt(target.number);
                }
                if (has()) result.changed += 1;
                else result.kept.push(target.number);
                result.after = comparable();
            }
            return result;
        }
        const whyFailed = function (result) {
            return result.cut ? TEXT.whyCut : result.failed.answer === null ? TEXT.whySilent : TEXT.whyRefused(result.failed.answer.reason);
        };

        async function applyFavourite(favourite) {
            if (!usable()) return;
            const before = comparable();
            const plan = window.X8Favourites.changes(favouriteValues(favourite), before, settable);
            if (plan.changes.length === 0) return;
            const total = plan.changes.length;
            /* A cut-off Apply can be undone later, on the same X8 only. */
            const appliedTo = x8();
            applying = favourite.id;
            sayFavourite(TEXT.applying(favourite.name, 1, total));
            draw();
            const result = await setEach(plan.changes, function (at, count) { sayFavourite(TEXT.applying(favourite.name, at, count)); });
            applying = null;
            /* Undo covers the settings that Apply asked for, and the two tunings, which the
               X8 moves by itself when Lowest bat call goes up. Of those it sets back only
               what the Apply changed and what nobody has changed since. */
            const numbers = plan.changes.map(function (change) { return change.number; }).concat([N.HET_TUNING, N.COMB_TUNING]);
            const undoApply = async function () {
                if (!usable()) return;
                if (x8() !== appliedTo) {
                    sayFavourite('');
                    return;
                }
                const back = window.X8Favourites.undoPlan(numbers, before, result.after, comparable(), settable, result.unsure);
                /* COMB tuning is not a setting of an X8 that cannot be set to it. */
                const unset = back.unset.filter(function (number) { return number !== N.COMB_TUNING; });
                if (back.targets.length === 0 && unset.length === 0) {
                    sayFavourite(TEXT.undoNothing);
                    return;
                }
                applying = favourite.id;
                sayFavourite(TEXT.undoing(1, Math.max(1, back.targets.length)));
                draw();
                const done = await setEach(back.targets, function (at, count) { sayFavourite(TEXT.undoing(at, count)); });
                applying = null;
                const kept = done.kept.concat(unset);
                if (done.failed) {
                    sayFavourite(TEXT.stopped(TEXT.undo, settingName(done.failed.number), whyFailed(done), done.changed, back.targets.length), true,
                        undoApply, done.cut ? 'cut' : 'apply', appliedTo);
                }
                else {
                    const since = back.since.length > 0 ? TEXT.undoSince(back.since.map(settingName)) : '';
                    if (kept.length > 0) sayFavourite(TEXT.undoKept(kept.map(settingName)) + (since === '' ? '' : ' ' + since), true);
                    else sayFavourite(since === '' ? TEXT.undone : TEXT.undoShort + ' ' + since);
                }
                draw();
            };
            const some = result.changed > 0 || result.kept.length > 0 || result.unsure !== null ? undoApply : null;
            const kind = some === null ? '' : result.cut ? 'cut' : 'apply';
            if (result.failed) sayFavourite(TEXT.stopped(TEXT.apply, settingName(result.failed.number), whyFailed(result), result.changed, total), true, some, kind, appliedTo);
            else if (result.kept.length > 0) sayFavourite(TEXT.appliedKept(favourite.name, result.changed, total, result.kept.map(settingName)), true, some, kind);
            else sayFavourite(TEXT.applied(favourite.name, result.changed), false, some, kind);
            draw();
        }

        /* The open favourite's panel: the changes, then Apply, Rename and Delete, or the name's
           field while it is renamed. */
        function buildPanel(favourite) {
            const node = make('div', 'favourite-panel');
            const table = make('table', 'favourite-changes');
            const head = make('tr');
            TEXT.changeColumns.forEach(function (column) {
                const cell = make('th', '', column);
                cell.scope = 'col';
                head.append(cell);
            });
            const body = make('tbody');
            const top = make('thead');
            top.append(head);
            table.append(top, body);
            const same = make('p', 'hint', TEXT.same);
            const skipped = make('p', 'hint');
            const actions = make('div', 'favourite-actions');
            let apply = null;
            let rename = null;
            let remove = null;
            if (renaming) {
                renameInput.value = favourite.name;
                actions.append(renameInput, renameSave, renameCancel);
            } else {
                apply = plainButton(TEXT.apply, 'link-button primary');
                apply.addEventListener('click', function () { applyFavourite(favourite); });
                rename = plainButton(TEXT.rename);
                rename.addEventListener('click', function () {
                    if (applying !== null) return;
                    renaming = true;
                    sayFavourite('');
                    rebuild();
                    renameInput.focus();
                    renameInput.select();
                });
                remove = plainButton(TEXT.remove);
                remove.addEventListener('click', function () {
                    if (applying !== null) return;
                    const snapshot = favourites.snapshot();
                    openId = null;
                    favourites.remove(favourite.id);
                    sayFavourite(TEXT.deleted(favourite.name), false, function () {
                        favourites.restore(snapshot);
                        sayFavourite(TEXT.restored(favourite.name));
                    });
                });
                actions.append(apply, rename, remove);
            }
            node.append(table, same, skipped, actions);
            return { node: node, table: table, body: body, same: same, skipped: skipped, apply: apply, rename: rename, remove: remove, shown: null };
        }

        /* Draws the list again: after the list changes, and when a favourite is opened or
           closed. The X8's regular answers only update the rows in place (drawFavourites),
           so a name that is being typed stays as it is. */
        function rebuild() {
            if (openId !== null && favourites.find(openId) === null) openId = null;
            rows = favourites.list().map(function (favourite) {
                const item = make('li');
                const button = make('button', 'file-name');
                button.type = 'button';
                const state = make('small');
                button.append(make('span', '', favourite.name), state);
                button.setAttribute('aria-expanded', String(openId === favourite.id));
                button.addEventListener('click', function () {
                    openId = openId === favourite.id ? null : favourite.id;
                    renaming = false;
                    rebuild();
                });
                item.append(button);
                const panel = openId === favourite.id ? buildPanel(favourite) : null;
                if (panel) item.append(panel.node);
                return { favourite: favourite, item: item, button: button, state: state, panel: panel };
            });
            favouriteList.replaceChildren.apply(favouriteList, rows.map(function (row) { return row.item; }));
            drawFavourites();
        }

        function drawFavourites() {
            const ready = known();
            emptyHint.hidden = rows.length > 0;
            favouriteList.hidden = rows.length === 0;
            saveOpen.hidden = naming;
            saveOpen.disabled = !ready || applying !== null;
            saveForm.hidden = !naming;
            saveButton.disabled = !ready || applying !== null;
            renameSave.disabled = applying !== null;
            /* A cut-off Apply's line is for the X8 it was made on. */
            if (undoKind === 'cut' && status !== null && x8() !== undoX8) sayFavourite('');
            /* Undo of an Apply needs what Apply needs. Undo of a delete or a save changes
               only the list. */
            undoButton.disabled = applying !== null || (undoKind !== '' && !usable());
            const now = ready ? comparable() : null;
            rows.forEach(function (row) {
                const plan = ready ? window.X8Favourites.changes(favouriteValues(row.favourite), now, settable) : null;
                const inUse = plan !== null && plan.changes.length === 0;
                setText(row.state, plan === null ? '' : inUse ? TEXT.inUse : TEXT.changeCount(plan.changes.length));
                row.button.classList.toggle('in-use', inUse);
                row.button.disabled = applying !== null;
                const panel = row.panel;
                if (panel === null) return;
                const lines = plan === null ? [] : plan.changes.map(function (change) {
                    return [settingName(change.number), valueText(change.number, change.from), valueText(change.number, change.to)];
                });
                const shown = JSON.stringify(lines);
                if (shown !== panel.shown) {
                    panel.shown = shown;
                    panel.body.replaceChildren.apply(panel.body, lines.map(function (line) {
                        const tr = make('tr');
                        const name = make('th', '', line[0]);
                        name.scope = 'row';
                        tr.append(name, make('td', '', line[1]), make('td', '', line[2]));
                        return tr;
                    }));
                }
                panel.table.hidden = lines.length === 0;
                panel.same.hidden = !inUse;
                panel.skipped.hidden = plan === null || plan.skipped.length === 0;
                setText(panel.skipped, plan === null || plan.skipped.length === 0 ? '' : TEXT.skipped(plan.skipped.length));
                if (panel.apply) panel.apply.disabled = !usable() || lines.length === 0;
                if (panel.rename) panel.rename.disabled = applying !== null;
                if (panel.remove) panel.remove.disabled = applying !== null;
            });
        }
        draws.push(drawFavourites);

        saveOpen.addEventListener('click', function () {
            naming = true;
            sayFavourite('');
            saveInput.value = favourites.freeName();
            drawFavourites();
            saveInput.focus();
            saveInput.select();
        });
        saveCancel.addEventListener('click', function () {
            naming = false;
            sayFavourite('');
            drawFavourites();
        });
        saveButton.addEventListener('click', function () {
            if (!known() || applying !== null) return;
            const snapshot = favourites.snapshot();
            const result = favourites.save(saveInput.value, settableValues());
            if (result === null) {
                sayFavourite(TEXT.nameNeeded, true);
                return;
            }
            naming = false;
            const name = result.favourite.name;
            sayFavourite(result.replaced ? TEXT.replaced(name) : TEXT.saved(name), false, !result.replaced ? null : function () {
                favourites.restore(snapshot);
                sayFavourite(TEXT.restoredEarlier(name));
            });
            drawFavourites();
        });
        renameCancel.addEventListener('click', function () {
            renaming = false;
            sayFavourite('');
            rebuild();
        });
        renameSave.addEventListener('click', function () {
            if (applying !== null) return;
            const typed = renameInput.value.trim();
            if (!favourites.rename(openId, typed)) {
                sayFavourite(typed === '' ? TEXT.nameNeeded : TEXT.nameTaken(typed), true);
                return;
            }
            renaming = false;
            sayFavourite('');
            rebuild();
        });
        favourites.onChange(rebuild);
        sayFavourite('');
        rebuild();

        const groups = {};
        Object.keys(SWITCHES).forEach(function (page) {
            const group = groups[page] = make('details', 'menu');
            group.append(make('summary', '', page));
            if (page === 'Sound') {
                group.append.apply(group, listenTo());
                group.append.apply(group, choice(N.AUTO_VOLUME, TEXT.autoVolume, TEXT.autoVolumes, TEXT.autoVolumeStates));
            }
            if (page === 'Detect') {
                group.append.apply(group, choice(N.LOWEST_BAT_CALL, TEXT.lowest, B.LOWEST_BAT_CALLS.map(String), TEXT.lowestHelp));
                group.append(make('p', 'setting-name', TEXT.mark));
            }
            SWITCHES[page].forEach(function (row) {
                group.append.apply(group, switchRow.apply(null, row));
                if (page === 'Detect') tableNames[row[0]] = TEXT.markNamed(row[1]);
            });
            container.append(group);
        });

        /* The CPU test. */

        const test = make('div', 'cpu-test');
        function option(name, help) {
            const row = make('div', 'switch-row');
            const label = make('label', 'check');
            const input = make('input');
            input.type = 'checkbox';
            input.checked = true;
            label.append(input, name);
            row.append(label, make('p', 'hint', help));
            test.append(row);
            return input;
        }
        test.append(make('h4', '', TEXT.cpuTest), make('p', 'hint', TEXT.cpuTestHelp));
        const calls = option(TEXT.calls, TEXT.callsHelp);
        const record = option(TEXT.record, TEXT.recordHelp);
        const button = make('button', 'command wide', TEXT.start);
        button.type = 'button';
        const bar = make('progress');
        bar.max = 1;
        bar.hidden = true;
        const testStatus = make('p', 'status one');
        testStatus.setAttribute('role', 'status');
        const results = make('div', 'cpu-results');
        const log = make('pre');
        log.tabIndex = 0;
        log.setAttribute('aria-label', TEXT.results);
        const copy = make('button', 'plain', TEXT.copy);
        copy.type = 'button';
        results.append(make('p', 'setting-name', TEXT.results), log, copy);
        results.hidden = true;
        const again = make('button', 'plain', TEXT.readAgain);
        again.type = 'button';
        again.hidden = true;
        test.append(button, bar, testStatus, again, results);
        groups.Tests.append(test);

        /* The log shown, by the X8's count of logs, or null. */
        let logShown = null;
        let following = false;
        let readingLog = false;

        function say(text, isError) {
            setText(testStatus, text);
            testStatus.classList.toggle('error', Boolean(isError));
        }

        draws.push(function () {
            setText(button, running ? TEXT.stop : TEXT.start);
            button.disabled = readingLog || (!running && (status === null || !status.screenOpen || values === null));
            calls.disabled = running;
            record.disabled = running;
        });

        function setRunning(now) {
            if (running === now) return;
            running = now;
            draw();
            testChanged();
        }

        /* The UART fix's count: one word of the X8's memory, which needs the Remote code. */

        const fix = make('div', 'cpu-test');
        const fixRead = make('button', 'plain', TEXT.uartFixRead);
        fixRead.type = 'button';
        const fixStatus = make('p', 'status one');
        fixStatus.setAttribute('role', 'status');
        fix.append(make('h4', '', TEXT.uartFix), make('p', 'hint', TEXT.uartFixHelp), fixRead, fixStatus);
        groups.Tests.append(fix);
        function sayFix(text, isError) {
            setText(fixStatus, text);
            fixStatus.classList.toggle('error', Boolean(isError));
        }
        draws.push(function () {
            fix.hidden = status === null || status.build < B.UART_FIX_BUILD;
            fixRead.disabled = running || readingLog || status === null || !status.codeNeeded;
            if (status !== null && !status.codeNeeded) sayFix(TEXT.uartFixNeedsCode);
            else if (fixStatus.textContent === TEXT.uartFixNeedsCode) sayFix('');
        });
        fixRead.addEventListener('click', async function () {
            const mine = session;
            sayFix('');
            const part = await request(B.readMemory(B.UART_FIX_COUNT, 4), function (parsed) {
                return (parsed.type === 'memory' && parsed.address === B.UART_FIX_COUNT) || (parsed.type === 'refused' && parsed.number === B.BAT.READ);
            }, REPLY_WAIT_MS);
            if (mine !== session) return;
            if (part === null || part.type !== 'memory' || part.bytes.length < 4) sayFix(TEXT.uartFixNotRead, true);
            else sayFix(TEXT.uartFixCount(new DataView(Uint8Array.from(part.bytes).buffer).getUint32(0, true)));
        });

        function askTest(bytes) {
            return request(bytes || B.cpuTest(), reply('cpu-test', B.BAT.CPU_TEST), REPLY_WAIT_MS);
        }

        /* Follows a running test to its end, then reads its log. After a start from this page,
           `before` is the X8's count of logs at the start, and the X8 may not have carried out
           the start yet. Otherwise it is null. */
        async function follow(before) {
            if (following) return;
            following = true;
            const mine = session;
            let silent = 0;
            let last = null;
            let logTries = LOG_TRIES;
            let early = before !== null ? 3 : 0;
            for (;;) {
                await delay(early > 0 || logTries < LOG_TRIES ? 700 : TEST_EVERY_MS);
                if (mine !== session) return;
                const state = await askTest();
                if (mine !== session) return;
                if (state === null || state.type !== 'cpu-test') {
                    silent += 1;
                    if (silent < 5) continue;
                    break;
                }
                silent = 0;
                if (!state.running && last === null && early > 1) {
                    early -= 1;
                    continue;
                }
                early = 0;
                /* The test has ended and its log is not there yet. A test stopped in its first
                   measurement has none. */
                if (!state.running && last !== null && state.logs === last.logs && last.done > 0 && logTries > 0) {
                    logTries -= 1;
                    continue;
                }
                if (!state.running) {
                    following = false;
                    bar.hidden = true;
                    setRunning(false);
                    if (last === null && state.logs === before) say(TEXT.notStarted, true);
                    else await readLog(state);
                    return;
                }
                last = state;
                setRunning(true);
                bar.hidden = false;
                bar.value = state.rows > 0 ? state.done / state.rows : 0;
                say(TEXT.progress(state.done, state.rows));
            }
            following = false;
            bar.hidden = true;
            setRunning(false);
            say(TEXT.lostTest, true);
        }

        async function readLog(state) {
            if (state.logLength === 0 || (state.logs === logShown && !results.hidden)) {
                say('');
                return;
            }
            const mine = session;
            readingLog = true;
            again.hidden = true;
            say(TEXT.reading(0));
            draw();
            /* Reads are in whole words, so this starts up to 3 bytes early and ends up to 3 late. */
            const from = B.CPU_LOG + state.logStart;
            const first = from - from % 4;
            const end = from + state.logLength;
            const bytes = [];
            let failed = false;
            while (first + bytes.length < end && !failed) {
                const address = first + bytes.length;
                const length = Math.min(B.READ_BYTES, Math.ceil((end - address) / 4) * 4);
                let part = null;
                for (let tries = 0; tries < (bytes.length === 0 ? FIRST_READ_TRIES : READ_TRIES) && part === null; tries += 1) {
                    part = await request(B.readMemory(address, length), function (parsed) {
                        return (parsed.type === 'memory' && parsed.address === address) || (parsed.type === 'refused' && parsed.number === B.BAT.READ);
                    }, REPLY_WAIT_MS);
                    if (mine !== session) return;
                }
                if (part === null || part.type !== 'memory' || part.bytes.length === 0) failed = true;
                else Array.prototype.push.apply(bytes, Array.from(part.bytes));
                say(TEXT.reading(Math.min(100, Math.round(100 * bytes.length / (end - first)))));
            }
            readingLog = false;
            again.hidden = !failed;
            if (failed) {
                say(TEXT.notRead, true);
            } else {
                logShown = state.logs;
                log.textContent = new TextDecoder().decode(Uint8Array.from(bytes.slice(from - first, end - first)));
                results.hidden = false;
                say('');
            }
            draw();
        }

        button.addEventListener('click', async function () {
            const mine = session;
            if (running) {
                await askTest(B.stopCpuTest());
                return;
            }
            say(TEXT.starting);
            /* First, so that detections and the waterfall are off when the test starts. */
            setRunning(true);
            const state = await askTest(B.startCpuTest(calls.checked, record.checked));
            if (mine !== session) return;
            if (state === null || state.type !== 'cpu-test' || !state.detectorOpen) {
                setRunning(false);
                say(state === null ? TEXT.silent(TEXT.cpuTest) : TEXT.notStarted, true);
                return;
            }
            results.hidden = true;
            again.hidden = true;
            follow(state.logs);
        });
        async function readLatest() {
            if (running || readingLog || following || !open()) return;
            const mine = session;
            const state = await askTest();
            if (mine !== session || state === null || state.type !== 'cpu-test' || running || readingLog) return;
            if (state.running) follow(null);
            else readLog(state);
        }
        again.addEventListener('click', readLatest);
        copy.addEventListener('click', function () {
            navigator.clipboard.writeText(log.textContent).then(function () {
                copy.textContent = TEXT.copied;
                setTimeout(function () { copy.textContent = TEXT.copy; }, 1500);
            }, function () {});
        });
        /* A test started on the X8, or the results of one, show when the group is opened. */
        groups.Tests.addEventListener('toggle', function () { if (groups.Tests.open) readLatest(); });

        function draw() {
            const known = status !== null && status.build >= B.SETTINGS_BUILD;
            container.hidden = !known;
            tuning.hidden = !known;
            headphones.hidden = !known;
            draws.forEach(function (one) { one(); });
        }

        function poll() {
            if (status === null || status.build < B.SETTINGS_BUILD || !open() || running || sent !== null) return;
            request(B.batSettings(), reply('bat-offered', B.BAT.SETTINGS), REPLY_WAIT_MS);
        }

        function packet(parsed) {
            if (parsed.type === 'bat-settings') values = parsed.values;
            else if (parsed.type === 'bat-offered') {
                offered = parsed;
                /* Started on the X8. */
                if (parsed.testing && !running) follow(null);
            }
            draw();
        }

        function show(latest) {
            const wasOpen = open();
            status = latest;
            draw();
            if (open() && (!wasOpen || values === null)) poll();
        }

        function reset() {
            session += 1;
            values = null;
            offered = null;
            status = null;
            /* Whoever waits for an answer to a change gets none. */
            const waiting = queue.concat(sent === null ? [] : [sent]);
            queue = [];
            sent = null;
            waiting.forEach(function (change) { if (change[2]) change[2](null); });
            /* An Apply that this cuts short writes its own line when it sees the end. A
               finished Apply's Undo ends with the connection: the next one may be another
               X8, or this X8 with other settings. */
            applying = null;
            if (undoKind === 'apply') sayFavourite('');
            running = false;
            following = false;
            readingLog = false;
            logShown = null;
            results.hidden = true;
            again.hidden = true;
            bar.hidden = true;
            say('');
            Object.keys(notes).forEach(function (number) { note(Number(number), ''); });
            draw();
        }

        reset();
        return { packet: packet, show: show, poll: poll, testing: function () { return running; }, reset: reset };
    }

    window.X8BluetoothBatSettings = { setUp: setUp };
}());
