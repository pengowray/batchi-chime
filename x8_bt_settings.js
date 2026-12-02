'use strict';

/* The X8 settings section of the X8 Bluetooth tab: TASCAM's own settings, which need no bat
   firmware. The controls are drawn from X8Bluetooth.SETTINGS (x8_bt.js), in the X8's own
   menus, plus the GAIN of each track.

   One store holds what the X8 has said each setting is. The X8 sends a settings packet for
   every setting after connecting, and after each change, whether the change came from this
   page or from the X8's own screen. A control shows only the store's value:
   - nothing is selected until the X8 has sent the value;
   - a press asks the X8 for the change and marks the control as waiting, and the control
     changes when the X8's packet arrives;
   - a refusal, or no packet within the wait, leaves the X8's value showing, with a line
     under the control saying which.

   x8_bt_tab.js calls X8BluetoothSettings.setUp once. Nothing here has run on an X8. */
(function () {
    const B = window.X8Bluetooth;

    const TEXT = {
        heading: 'X8 settings',
        none: '–',
        track: function (number) { return 'Track ' + number; },
        input: function (number) { return 'Input ' + number; },
        gain: 'GAIN',
        /* The X8 shows a track's GAIN in dB, in steps of 0.5. */
        decibels: function (steps) { return (steps / 2).toFixed(1) + ' dB'; },
        lower: function (row) { return row + ', GAIN 0.5 dB lower'; },
        higher: function (row) { return row + ', GAIN 0.5 dB higher'; },
        bitDepth: 'BIT DEPTH',
        bitRate: 'BIT RATE',
        refused: function (name, reason) {
            if (reason === 'unknown') return name + ': the X8 does not know this setting.';
            return name + ': the X8 refused (' + reason + ').';
        },
        silent: function (name) { return name + ': no answer from the X8. Not changed.'; },
        notSent: function (name) { return name + ': not sent. The connection to the X8 failed.'; }
    };

    const REPLY_WAIT_MS = 2000;

    function make(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    /* `container` is the section's element. `send(packet)` writes to the X8 and returns a
       promise. `showApp(name)` gets the name of the app that is open on the X8.
       Returns { packet(parsed), reset() }: every packet from the X8 goes to packet(), and
       reset() forgets everything at the end of a connection. */
    function setUp(container, send, showApp) {
        /* The X8's values, by 'key:index'. */
        const values = {};
        let gains = null;
        let limits = null;
        /* Changes asked for and not yet answered, by the same ids, and 'gains'. */
        const waiting = {};
        /* Each control's redraw, by id. */
        const draws = {};
        const notes = {};

        const byKey = function (key) { return B.SETTINGS.find(function (setting) { return setting.key === key; }); };
        const idOf = function (setting, index) { return setting.key + ':' + index; };

        function rowName(setting, index) {
            const number = index + (setting.first || 1);
            return setting.per === 'track' ? TEXT.track(number) : TEXT.input(number);
        }

        /* A control's name in a message: the X8's name, after its track or input. */
        function nameOf(setting, index) {
            if (setting.key === 'bitDepth') return values['fileFormat:0'] === 1 ? TEXT.bitRate : TEXT.bitDepth;
            return setting.per ? rowName(setting, index) + ', ' + setting.name : setting.name;
        }

        function optionsOf(setting) {
            if (!setting.optionsBy) return setting.options;
            const picked = values[setting.optionsBy + ':0'];
            return picked === undefined ? [] : setting.options[picked] || [];
        }

        function note(id, text) {
            if (!notes[id]) return;
            notes[id].textContent = text;
            notes[id].hidden = text === '';
        }

        function redraw(id) {
            if (draws[id]) draws[id]();
        }

        function endWait(id, message) {
            if (waiting[id]) clearTimeout(waiting[id].timer);
            delete waiting[id];
            note(id, message);
            redraw(id);
        }

        function startWait(id, name, more) {
            if (waiting[id]) clearTimeout(waiting[id].timer);
            waiting[id] = Object.assign({ name: name }, more);
            waiting[id].timer = setTimeout(function () {
                /* The gains can be answered with other values than were asked for: the X8
                   limits them, and skips a track with AUTO GAIN on. That is an answer. */
                endWait(id, waiting[id].heard ? '' : TEXT.silent(name));
            }, REPLY_WAIT_MS);
            note(id, '');
            redraw(id);
        }

        function ask(setting, index, value) {
            const id = idOf(setting, index);
            const name = nameOf(setting, index);
            startWait(id, name, { wanted: value });
            send(B.changeSetting(setting, value, index)).catch(function () {
                if (waiting[id]) endWait(id, TEXT.notSent(name));
            });
        }

        /* Controls */

        /* A few named options in a row: the selected one is the X8's value. */
        function choice(setting) {
            const id = idOf(setting, 0);
            const field = make('fieldset', 'choice setting');
            const legend = make('legend', '', setting.name);
            field.append(legend);
            notes[id] = make('p', 'setting-note');
            notes[id].setAttribute('role', 'status');
            notes[id].hidden = true;
            let shown = null;
            draws[id] = function () {
                const options = optionsOf(setting);
                if (setting.key === 'bitDepth') {
                    const format = values['fileFormat:0'];
                    legend.textContent = format === 1 ? TEXT.bitRate : format === 0 ? TEXT.bitDepth : setting.name;
                }
                if (shown !== options) {
                    shown = options;
                    Array.from(field.querySelectorAll('label')).forEach(function (label) { label.remove(); });
                    options.forEach(function (option) {
                        const label = make('label');
                        const input = make('input');
                        input.type = 'radio';
                        input.name = 'bt-setting-' + setting.key;
                        input.value = String(option[0]);
                        /* The press only asks. The radio goes back to the X8's value at once
                           and moves when the X8 answers. */
                        input.addEventListener('change', function () { ask(setting, 0, option[0]); });
                        label.append(input, make('span', '', option[1]));
                        field.append(label);
                    });
                    field.dataset.count = String(options.length);
                }
                const wait = waiting[id];
                field.querySelectorAll('input').forEach(function (input) {
                    input.checked = Number(input.value) === values[id];
                    input.parentNode.classList.toggle('asked', Boolean(wait) && Number(input.value) === wait.wanted);
                });
                field.setAttribute('aria-busy', String(Boolean(wait)));
            };
            return [field, notes[id]];
        }

        /* A menu of options for one track or input, in a table row. */
        function picker(setting, index) {
            const id = idOf(setting, index);
            const select = make('select');
            select.setAttribute('aria-label', nameOf(setting, index));
            const unknown = new Option(TEXT.none, '');
            unknown.disabled = true;
            select.add(unknown);
            setting.options.forEach(function (option) { select.add(new Option(option[1], String(option[0]))); });
            select.addEventListener('change', function () {
                const value = Number(select.value);
                ask(setting, index, value);
            });
            draws[id] = function () {
                const value = values[id];
                const known = value !== undefined && setting.options.some(function (option) { return option[0] === value; });
                select.value = known ? String(value) : '';
                select.setAttribute('aria-busy', String(Boolean(waiting[id])));
            };
            return select;
        }

        /* The GAIN of one track: the X8's value between a lower and a higher button. */
        function gainControl(index) {
            const row = TEXT.track(index + 1);
            const box = make('div', 'gain');
            const lower = make('button', 'command', '−');
            const value = make('span', 'gain-value');
            const higher = make('button', 'command', '+');
            lower.type = 'button';
            higher.type = 'button';
            lower.setAttribute('aria-label', TEXT.lower(row));
            higher.setAttribute('aria-label', TEXT.higher(row));
            function step(change) {
                if (gains === null) return;
                /* A press while an earlier one is unanswered goes on from what was asked.
                   All six tracks go in the one message, the others as the X8 has them. */
                const base = waiting.gains ? waiting.gains.wanted : gains;
                const top = limits === null ? 255 : limits[index];
                const wanted = base.slice();
                wanted[index] = Math.max(0, Math.min(top, base[index] + change));
                if (wanted[index] === base[index]) return;
                startWait('gains', row + ', ' + TEXT.gain, { wanted: wanted, heard: false });
                send(B.setTrackGains(wanted)).catch(function () {
                    if (waiting.gains) endWait('gains', TEXT.notSent(row + ', ' + TEXT.gain));
                });
            }
            lower.addEventListener('click', function () { step(-1); });
            higher.addEventListener('click', function () { step(1); });
            box.append(lower, value, higher);
            return {
                node: box,
                draw: function () {
                    const known = gains !== null;
                    const text = known ? TEXT.decibels(gains[index]) : TEXT.none;
                    if (value.textContent !== text) value.textContent = text;
                    const asked = waiting.gains ? waiting.gains.wanted[index] : known ? gains[index] : 0;
                    lower.disabled = !known || asked <= 0;
                    higher.disabled = !known || (limits !== null && asked >= limits[index]);
                    box.setAttribute('aria-busy', String(Boolean(waiting.gains) && known && waiting.gains.wanted[index] !== gains[index]));
                }
            };
        }

        /* A table for the settings of one menu that have a value for each track or input:
           a row for each, a column for each setting. `gainColumn` adds the tracks' GAIN. */
        function table(per, settings, gainColumn) {
            const count = Math.max.apply(null, settings.map(function (setting) { return setting.count + (setting.first || 1) - 1; }));
            const grid = make('div', 'setting-table');
            grid.style.setProperty('--columns', String(settings.length + (gainColumn ? 1 : 0)));
            grid.append(make('span', 'setting-head'));
            if (gainColumn) grid.append(make('span', 'setting-head', TEXT.gain));
            settings.forEach(function (setting) { grid.append(make('span', 'setting-head', setting.name)); });
            const gainDraws = [];
            for (let number = 1; number <= count; number += 1) {
                grid.append(make('span', 'setting-row', per === 'track' ? TEXT.track(number) : TEXT.input(number)));
                if (gainColumn) {
                    const control = gainControl(number - 1);
                    gainDraws.push(control.draw);
                    grid.append(control.node);
                }
                const rowNotes = [];
                settings.forEach(function (setting) {
                    const index = number - (setting.first || 1);
                    if (index < 0 || index >= setting.count) {
                        grid.append(make('span'));
                        return;
                    }
                    grid.append(picker(setting, index));
                    const id = idOf(setting, index);
                    notes[id] = make('p', 'setting-note wide');
                    notes[id].setAttribute('role', 'status');
                    notes[id].hidden = true;
                    rowNotes.push(notes[id]);
                });
                rowNotes.forEach(function (rowNote) { grid.append(rowNote); });
            }
            if (gainColumn) {
                notes.gains = make('p', 'setting-note wide');
                notes.gains.setAttribute('role', 'status');
                notes.gains.hidden = true;
                grid.append(notes.gains);
                draws.gains = function () { gainDraws.forEach(function (draw) { draw(); }); };
            }
            return grid;
        }

        /* The section: a closed group for each of the X8's menus, in the table's order. */
        container.append(make('h3', '', TEXT.heading));
        const menus = [];
        B.SETTINGS.forEach(function (setting) {
            if (setting.menu && menus.indexOf(setting.menu) < 0) menus.push(setting.menu);
        });
        menus.forEach(function (menu) {
            const group = make('details', 'menu');
            group.append(make('summary', '', menu));
            const inMenu = B.SETTINGS.filter(function (setting) { return setting.menu === menu && !setting.readOnly; });
            inMenu.filter(function (setting) { return !setting.per; }).forEach(function (setting) {
                group.append.apply(group, choice(setting));
            });
            ['track', 'input'].forEach(function (per) {
                const settings = inMenu.filter(function (setting) { return setting.per === per; });
                /* The tracks' GAIN belongs with the X8's INPUT SETTINGS. */
                if (settings.length > 0) group.append(table(per, settings, per === 'track' && menu === byKey('lowCut').menu));
            });
            container.append(group);
        });

        function redrawAll() {
            Object.keys(draws).forEach(redraw);
            const app = byKey('app');
            const value = values[idOf(app, 0)];
            const named = app.options.find(function (option) { return option[0] === value; });
            showApp(value === undefined ? TEXT.none : named ? named[1] : String(value));
        }

        function packet(parsed) {
            if (parsed.type === 'setting') {
                const found = B.readSetting(parsed);
                if (!found) return;
                const id = idOf(found.setting, found.index);
                values[id] = found.value;
                if (waiting[id]) endWait(id, '');
                if (found.setting.key === 'app' || found.setting.key === 'fileFormat') redrawAll();
                else redraw(id);
            } else if (parsed.type === 'track-gains') {
                gains = parsed.values;
                const wait = waiting.gains;
                if (wait && wait.wanted.every(function (value, i) { return value === gains[i]; })) endWait('gains', '');
                else if (wait) wait.heard = true;
                redraw('gains');
            } else if (parsed.type === 'track-gain-limits') {
                limits = parsed.values;
                redraw('gains');
            } else if (parsed.type === 'refused' && parsed.classByte === B.CLASS.SETTING) {
                if (parsed.number === B.TRACK_GAINS) {
                    if (waiting.gains) endWait('gains', TEXT.refused(waiting.gains.name, parsed.reason));
                    return;
                }
                const setting = B.SETTINGS.find(function (row) { return row.number === parsed.number; });
                if (!setting) return;
                /* The refusal is the request sent back: argument 1 is the track or input. */
                const id = idOf(setting, setting.per ? parsed.request[7] & 0x3f : 0);
                if (waiting[id]) endWait(id, TEXT.refused(waiting[id].name, parsed.reason));
            }
        }

        function reset() {
            Object.keys(values).forEach(function (id) { delete values[id]; });
            gains = null;
            limits = null;
            Object.keys(waiting).forEach(function (id) {
                clearTimeout(waiting[id].timer);
                delete waiting[id];
            });
            Object.keys(notes).forEach(function (id) { note(id, ''); });
            redrawAll();
        }

        redrawAll();
        return { packet: packet, reset: reset };
    }

    window.X8BluetoothSettings = { setUp: setUp };
}());
