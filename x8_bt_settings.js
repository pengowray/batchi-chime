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

   x8_bt_tab.js calls X8BluetoothSettings.setUp once. Most of the settings have been
   changed on a real X8 from this page's packets. */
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
        /* The X8's clock beside this device's, when the X8 last sent it. */
        clock: function (parts, difference) {
            const pad = function (value) { return String(value).padStart(2, '0'); };
            const text = parts.year + '-' + pad(parts.month) + '-' + pad(parts.day) + ' ' + pad(parts.hour) + ':' + pad(parts.minute) + ':' + pad(parts.second);
            const size = Math.abs(difference);
            if (size < 2) return text + ', same as this device';
            const amount = size < 120 ? size + ' s' : size < 7200 ? Math.round(size / 60) + ' min' : size < 172800 ? Math.round(size / 3600) + ' h' : Math.round(size / 86400) + ' days';
            return text + ', ' + amount + (difference < 0 ? ' behind this device' : ' ahead of this device');
        },
        /* Under the MIXER group's name: the one fact about LEVEL's numbers that is known. */
        mixerScale: 'LEVEL is 0 to 127. 97 is 0 dB.',
        reset: function (value) { return 'Set to ' + value; },
        resetSlider: function (value) { return 'Double-click: set to ' + value; },
        setClock: 'Set from this device\u2019s clock',
        /* PAN as the X8 shows it: L20 to C to R20. */
        pan: function (value) { return value === 20 ? 'C' : value < 20 ? 'L' + (20 - value) : 'R' + (value - 20); },
        /* Beside the control of a track whose reply from the X8 had the stereo link bit.
           `noun` is tracks or inputs; the numbers are the pair's. */
        linked: function (noun, first, second) { return 'STEREO LINK is on for ' + noun + ' ' + first + ' and ' + second; },
        tracks: 'tracks',
        inputs: 'inputs',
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
    /* The settings that a change of each of these also changes on the X8, by key. */
    const TIED = { recPause: ['preRec', 'autoRec'], preRec: ['recPause'], autoRec: ['recPause'] };

    function make(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    /* `container` is the section's element. `send(packet)` writes to the X8 and returns a
       promise. `showApp(name)` gets the name of the app that is open on the X8.
       `changed()` is called after any value, wait or note changes, for the controls that
       x8_bt_tab.js draws from these settings (PRE REC beside Record, the AUTO REC lines).
       Returns { packet(parsed), reset(), value(key), change(key, value), waiting(key),
       noteText(key) }: every packet from the X8 goes to packet(), and reset() forgets
       everything at the end of a connection. */
    function setUp(container, send, showApp, changed) {
        /* The X8's values, by 'key:index'. */
        const values = {};
        /* The tracks that are stereo linked, by the same ids. */
        const linked = {};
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

        /* A number setting's value as the X8 shows it. */
        function valueText(setting, value) {
            if (setting.format === 'pan') return TEXT.pan(value);
            return String(value) + (setting.unit ? ' ' + setting.unit : '');
        }

        function noteFor(id, className) {
            notes[id] = make('p', className || 'setting-note');
            notes[id].setAttribute('role', 'status');
            notes[id].hidden = true;
            return notes[id];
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
            if (changed) changed();
        }

        function redraw(id) {
            if (draws[id]) draws[id]();
            if (changed) changed();
        }

        /* The link icon (two chain links: a padlock was read as "cannot change") for a control of a track whose reply from the X8 has the stereo link
           bit. The X8 copies a linked track's LOW CUT to the other track of the pair; what it
           does with LEVEL and PAN has not been read. The icon takes no room while the
           track is not linked. */
        function lockFor(setting, index, control) {
            const id = idOf(setting, index);
            const box = make('span', 'linked-control');
            const lock = make('span', 'link-lock');
            lock.setAttribute('role', 'img');
            lock.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';
            const first = (index & ~1) + (setting.first || 1);
            const text = TEXT.linked(setting.per === 'track' ? TEXT.tracks : TEXT.inputs, first, first + 1);
            lock.setAttribute('aria-label', text);
            lock.title = text;
            lock.hidden = true;
            box.append(lock, control);
            const draw = draws[id];
            draws[id] = function () {
                draw();
                lock.hidden = !linked[id];
            };
            return box;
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

        /* The value that a double-click on the slider sets. A stereo linked pair at the centre
           goes back to L20 and R20, so that a second double-click gives the pair its stereo
           again. */
        function resetValue(setting, index) {
            const id = idOf(setting, index);
            if (setting.format === 'pan' && linked[id] && values[id] === setting.reset) return setting.range[index % 2];
            return setting.reset;
        }

        /* A number: a slider at the X8's value, with the value beside it. A setting with
           `reset` has a mark on the slider there; a double-click on the slider or a press on
           the value sets it. Letting go asks
           for the change, and the slider goes back to the X8's value until the X8 answers. */
        function slider(setting, index) {
            const id = idOf(setting, index);
            const box = make('div', 'slider');
            const input = make('input');
            input.type = 'range';
            input.min = String(setting.range[0]);
            input.max = String(setting.range[1]);
            input.setAttribute('aria-label', nameOf(setting, index));
            const resets = setting.reset !== undefined;
            /* The number is in a span of its own beside the button's reset arrow. */
            const value = make(resets ? 'button' : 'span', 'slider-value');
            const number = resets ? make('span') : value;
            if (resets) {
                value.type = 'button';
                value.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>';
                value.append(number);
                box.classList.add('resets');
                const mark = make('datalist');
                mark.id = 'bt-reset-' + setting.key + '-' + index;
                mark.append(new Option('', String(setting.reset)));
                input.setAttribute('list', mark.id);
                box.append(mark);
                const reset = function () {
                    dragging = false;
                    const wanted = resetValue(setting, index);
                    if (values[id] === undefined) return;
                    if (wanted !== values[id] || waiting[id]) ask(setting, index, wanted);
                    else redraw(id);
                };
                input.addEventListener('dblclick', reset);
                value.addEventListener('click', reset);
            }
            let dragging = false;
            input.addEventListener('input', function () {
                dragging = true;
                number.textContent = valueText(setting, Number(input.value));
                value.classList.add('asked');
            });
            input.addEventListener('change', function () {
                dragging = false;
                const wanted = Number(input.value);
                if (wanted !== values[id]) ask(setting, index, wanted);
                else redraw(id);
            });
            box.append(input, value);
            draws[id] = function () {
                const known = values[id] !== undefined;
                input.disabled = !known;
                if (dragging) return;
                input.value = known ? String(values[id]) : String(setting.range[0]);
                number.textContent = known ? valueText(setting, values[id]) : TEXT.none;
                if (resets) {
                    const wanted = resetValue(setting, index);
                    value.disabled = !known || wanted === values[id];
                    const hint = known && wanted !== values[id] ? TEXT.reset(valueText(setting, wanted)) : '';
                    value.title = hint;
                    input.title = hint === '' ? '' : TEXT.resetSlider(valueText(setting, wanted));
                    value.setAttribute('aria-label', nameOf(setting, index) + ' ' + number.textContent + (hint === '' ? '' : '. ' + hint));
                }
                value.classList.remove('asked');
                box.setAttribute('aria-busy', String(Boolean(waiting[id])));
            };
            return box;
        }

        /* A setting on a line of its own: its name, then a menu or a slider. */
        function line(setting) {
            const id = idOf(setting, 0);
            const row = make('div', 'setting-line');
            row.append(make('span', 'setting-name', setting.name), setting.range ? slider(setting, 0) : picker(setting, 0));
            return [row, noteFor(id)];
        }

        /* The X8's clock: what the X8 last said it is, and a button that sets it from this
           device. The X8 is asked each time the group is opened, and after a set. */
        function dateTime(setting, group) {
            const id = idOf(setting, 0);
            const row = make('div', 'setting-line clock-line');
            const value = make('span', 'clock-value');
            const button = make('button', 'plain', TEXT.setClock);
            button.type = 'button';
            row.append(make('span', 'setting-name', setting.name), value);
            const read = function () { send(B.getSetting(setting.number)).catch(function () {}); };
            group.addEventListener('toggle', function () { if (group.open) read(); });
            button.addEventListener('click', function () {
                startWait(id, setting.name, {});
                send(B.setDateTime(new Date())).then(read).catch(function () {
                    if (waiting[id]) endWait(id, TEXT.notSent(setting.name));
                });
            });
            draws[id] = function () {
                const known = values[id];
                const text = known ? TEXT.clock(known.parts, known.difference) : TEXT.none;
                if (value.textContent !== text) value.textContent = text;
                button.setAttribute('aria-busy', String(Boolean(waiting[id])));
            };
            return [row, button, noteFor(id)];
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
                    grid.append(lockFor(setting, index, setting.range ? slider(setting, index) : picker(setting, index)));
                    rowNotes.push(noteFor(idOf(setting, index), 'setting-note wide'));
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
            if (menu === byKey('mixerLevel').menu) group.append(make('p', 'hint', TEXT.mixerScale));
            inMenu.filter(function (setting) { return !setting.per; }).forEach(function (setting) {
                /* Up to four options fit a row of buttons; more go in a menu. */
                const long = setting.range || (Array.isArray(setting.options) && setting.options.length > 4);
                const parts = setting.special === 'dateTime' ? dateTime(setting, group) : long ? line(setting) : choice(setting);
                group.append.apply(group, parts);
            });
            ['track', 'input'].forEach(function (per) {
                const settings = inMenu.filter(function (setting) { return setting.per === per; });
                /* The tracks' GAIN belongs with the X8's INPUT SETTINGS. */
                if (settings.length > 0) group.append(table(per, settings, per === 'track' && menu === byKey('lowCut').menu));
            });
            container.append(group);
        });

        function redrawAll() {
            Object.keys(draws).forEach(function (id) { draws[id](); });
            if (changed) changed();
            const app = byKey('app');
            const value = values[idOf(app, 0)];
            const named = app.options.find(function (option) { return option[0] === value; });
            showApp(value === undefined ? TEXT.none : named ? named[1] : String(value));
        }

        function packet(parsed) {
            if (parsed.type === 'date-time') {
                /* The difference is taken as the packet arrives, so it stays true while the
                   date and time shown grow old. */
                const now = new Date();
                const sent = new Date(parsed.year, parsed.month - 1, parsed.day, parsed.hour, parsed.minute, parsed.second);
                const id = idOf(byKey('dateTime'), 0);
                values[id] = { parts: parsed, difference: Math.round((sent.getTime() - now.getTime()) / 1000) };
                if (waiting[id]) endWait(id, '');
                else redraw(id);
            } else if (parsed.type === 'setting') {
                const found = B.readSetting(parsed);
                if (!found) return;
                const id = idOf(found.setting, found.index);
                values[id] = found.value;
                linked[id] = found.linked;
                /* REC PAUSE, PRE REC and AUTO REC change each other on the X8 (x8_bt.js). Whether
                   the X8 then sends the others by itself is not known, so after a change from
                   this page they are asked for. */
                if (waiting[id] && TIED[found.setting.key]) {
                    TIED[found.setting.key].forEach(function (key) { send(B.getSetting(byKey(key).number)).catch(function () {}); });
                }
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
            Object.keys(linked).forEach(function (id) { delete linked[id]; });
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
        /* A setting's value by its key (x8_bt.js), or undefined before the X8 has sent it. */
        return {
            packet: packet,
            reset: reset,
            value: function (key) { return values[key + ':0']; },
            /* Asks the X8 for a new value of a setting that has one value, as its own control does. */
            change: function (key, value) { ask(byKey(key), 0, value); },
            /* The value asked for and not answered yet, or undefined. */
            waiting: function (key) { return waiting[key + ':0'] ? waiting[key + ':0'].wanted : undefined; },
            /* The line under the setting's control: why the last change did not happen, or ''. */
            noteText: function (key) { return notes[key + ':0'] && !notes[key + ':0'].hidden ? notes[key + ':0'].textContent : ''; }
        };
    }

    window.X8BluetoothSettings = { setUp: setUp };
}());
