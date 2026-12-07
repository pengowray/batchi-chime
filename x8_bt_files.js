'use strict';

/* The BROWSE group of the X8 Bluetooth tab: the files on the X8's card, with the packets
   TASCAM's app sends (x8_bt.js). It lists the current folder, opens a folder, goes up a
   folder, makes a file the current one (PLAY then plays it), and deletes a file after a
   question that names it. The X8 takes these commands only while it is stopped, and
   refuses them otherwise; the refusal is shown.

   Not here, because the app's code for them was not read: a file's information, rename,
   protect, new folders, and deleting a folder or several files.

   x8_bt_tab.js calls X8BluetoothFiles.setUp once. Listing and opening files have been
   used on a real X8; deleting has not. */
(function () {
    const B = window.X8Bluetooth;

    const TEXT = {
        heading: 'BROWSE',
        up: 'Up a folder',
        reload: 'Reload',
        folder: 'folder',
        protect: 'protected',
        remove: 'Delete',
        cancel: 'Cancel',
        empty: 'No files in this folder.',
        /* The X8's own names for the app that made a file. */
        apps: { 1: 'ASMR', 2: 'MANUAL', 3: 'MUSIC', 4: 'VOICE', 5: 'FIELD', 6: 'PODCAST', 9: 'POCKET STUDIO' },
        inFolder: function (name) { return 'Folder: ' + name; },
        confirm: function (name) { return 'Delete ' + name + ' from the X8’s card?'; },
        refused: function (reason) {
            if (reason === 'not allowed now') return 'BROWSE: the X8 refused (not allowed now). It takes file commands only while stopped.';
            return 'BROWSE: the X8 refused (' + reason + ').';
        },
        silent: 'BROWSE: no answer from the X8.',
        notSent: 'BROWSE: not sent. The connection to the X8 failed.'
    };

    const REPLY_WAIT_MS = 2000;

    function make(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    /* `container` is the group's place on the page. `send(packets)` writes to the X8 and
       returns a promise. Returns { packet(parsed), reset() }. */
    function setUp(container, send) {
        /* The current folder's entries, or null before the X8 has sent a list. */
        let entries = null;
        /* The number of the X8's current file, or null. */
        let current = null;
        /* The names of the folders opened from this page, innermost last. The folder the
           X8 was in to begin with is not known. */
        let trail = [];
        /* What the next list will show: a folder to add to the trail, or one to drop. */
        let move = null;
        /* The number of the file whose deletion is being asked about, or null. */
        let asking = null;
        let waitTimer = null;

        const group = make('details', 'menu');
        group.append(make('summary', '', TEXT.heading));
        const bar = make('div', 'file-bar');
        const up = make('button', 'plain', TEXT.up);
        const reload = make('button', 'plain', TEXT.reload);
        up.type = 'button';
        reload.type = 'button';
        bar.append(up, reload);
        const place = make('p', 'hint');
        const note = make('p', 'setting-note');
        note.setAttribute('role', 'status');
        const list = make('ul', 'file-list');
        group.append(bar, place, note, list);
        container.append(group);

        function say(text) {
            note.textContent = text;
            note.hidden = text === '';
        }

        function waitForList() {
            clearTimeout(waitTimer);
            list.setAttribute('aria-busy', 'true');
            waitTimer = setTimeout(function () {
                list.setAttribute('aria-busy', 'false');
                move = null;
                say(TEXT.silent);
            }, REPLY_WAIT_MS);
        }

        function sendOrSay(packets) {
            say('');
            send(packets).catch(function () {
                clearTimeout(waitTimer);
                list.setAttribute('aria-busy', 'false');
                say(TEXT.notSent);
            });
        }

        /* Each command goes in a write of its own, then the list is asked for again, as
           TASCAM's app does. */
        function load() {
            waitForList();
            sendOrSay(B.reloadFiles());
        }

        function act(packet) {
            asking = null;
            sendOrSay(packet);
            load();
        }

        function draw() {
            place.textContent = trail.length > 0 ? TEXT.inFolder(trail.join(' / ')) : '';
            place.hidden = trail.length === 0;
            list.replaceChildren();
            if (entries === null) return;
            if (entries.length === 0) {
                list.append(make('li', 'file-empty', TEXT.empty));
                return;
            }
            entries.forEach(function (entry) {
                const row = make('li', 'file-row');
                const open = make('button', 'file-name');
                open.type = 'button';
                open.append(make('span', '', entry.name));
                const kind = entry.folder ? TEXT.folder : TEXT.apps[entry.app] || '';
                if (kind) open.append(make('small', '', kind));
                if (!entry.folder && entry.number === current) open.setAttribute('aria-current', 'true');
                open.addEventListener('click', function () {
                    if (entry.folder) {
                        move = { open: entry.name };
                        act(B.openFolder(entry.number));
                    } else {
                        act(B.selectFile(entry.number));
                    }
                });
                row.append(open);
                if (!entry.folder && entry.protect) {
                    row.append(make('span', 'file-protect', TEXT.protect));
                } else if (!entry.folder) {
                    const remove = make('button', 'plain', TEXT.remove);
                    remove.type = 'button';
                    remove.addEventListener('click', function () {
                        asking = entry.number;
                        draw();
                    });
                    row.append(remove);
                }
                list.append(row);
                if (asking === entry.number && !entry.folder) {
                    /* The question names the file, under its row, and Delete here is the
                       press that deletes. */
                    const question = make('li', 'file-confirm');
                    const yes = make('button', 'plain danger', TEXT.remove);
                    const no = make('button', 'plain', TEXT.cancel);
                    yes.type = 'button';
                    no.type = 'button';
                    yes.addEventListener('click', function () { act(B.deleteFile(entry.number)); });
                    no.addEventListener('click', function () {
                        asking = null;
                        draw();
                    });
                    question.append(make('span', '', TEXT.confirm(entry.name)), yes, no);
                    list.append(question);
                }
            });
        }

        function packet(parsed) {
            if (parsed.type === 'file-list') {
                clearTimeout(waitTimer);
                list.setAttribute('aria-busy', 'false');
                if (parsed.first) {
                    entries = parsed.entries;
                    /* The list that follows an opened folder is that folder's. */
                    if (move && move.open) trail.push(move.open);
                    else if (move && move.up) trail.pop();
                    move = null;
                    asking = null;
                } else {
                    entries = (entries || []).concat(parsed.entries);
                }
                draw();
            } else if (parsed.type === 'file-index' || parsed.type === 'file-selected') {
                current = parsed.number;
                draw();
            } else if (parsed.type === 'refused' && parsed.classByte === B.CLASS.FILE) {
                clearTimeout(waitTimer);
                list.setAttribute('aria-busy', 'false');
                move = null;
                say(TEXT.refused(parsed.reason));
            }
        }

        function reset() {
            clearTimeout(waitTimer);
            entries = null;
            current = null;
            trail = [];
            move = null;
            asking = null;
            say('');
            list.setAttribute('aria-busy', 'false');
            draw();
        }

        up.addEventListener('click', function () {
            move = { up: true };
            act(B.folderUp());
        });
        reload.addEventListener('click', load);
        /* The list is asked for when the group is opened, not on connecting. */
        group.addEventListener('toggle', function () { if (group.open) load(); });

        reset();
        return { packet: packet, reset: reset };
    }

    window.X8BluetoothFiles = { setUp: setUp };
}());
