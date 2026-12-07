'use strict';

/* The X8s this browser remembers, for the two X8 tabs. Each has a name the user gives, the
   Remote code (the text of the Remote code field; it may be empty), and the Web Bluetooth id of the
   device once it has been connected, with the name the device gave. One of them is selected. They are kept in
   localStorage under one key. A browser that refuses storage still gets a working list,
   which lasts until the page is closed. tools/test_x8_devices.mjs tests this file. */
(function (root) {
    const STORAGE_KEY = 'x8-devices';
    const NAME_LENGTH = 30;

    function digitsOf(code) {
        const digits = String(code || '').replace(/\s+/g, '');
        return /^\d{6}$/.test(digits) ? digits : null;
    }

    /* The remembered list from stored text, or an empty one when the text is missing or is
       not such a list. */
    function read(text) {
        let value = null;
        try {
            value = JSON.parse(text);
        } catch (error) {
            /* Not JSON: the same as nothing stored. */
        }
        const state = { devices: [], selected: null, nextId: 1 };
        if (value === null || typeof value !== 'object' || !Array.isArray(value.devices)) return state;
        value.devices.forEach(function (device) {
            if (device === null || typeof device !== 'object' || !Number.isInteger(device.id) || device.id < 1) return;
            if (typeof device.name !== 'string' || device.name.trim() === '') return;
            if (state.devices.some(function (kept) { return kept.id === device.id; })) return;
            state.devices.push({
                id: device.id,
                name: device.name.trim().slice(0, NAME_LENGTH),
                code: typeof device.code === 'string' ? device.code : '',
                bluetoothId: typeof device.bluetoothId === 'string' && device.bluetoothId !== '' ? device.bluetoothId : null,
                bluetoothName: typeof device.bluetoothName === 'string' ? device.bluetoothName : ''
            });
            state.nextId = Math.max(state.nextId, device.id + 1);
        });
        const selected = state.devices.find(function (device) { return device.id === value.selected; });
        state.selected = selected ? selected.id : state.devices.length > 0 ? state.devices[0].id : null;
        return state;
    }

    /* Opens the list kept in `storage` (localStorage, or null for none). `legacyCode` is the
       one Remote code that the page kept before it had this list: when nothing is stored yet and
       it is a whole code, it becomes the first X8. */
    function open(storage, legacyCode) {
        let stored = null;
        try {
            stored = storage ? storage.getItem(STORAGE_KEY) : null;
        } catch (error) {
            /* Private windows can refuse storage. */
        }
        const state = read(stored);
        const listeners = [];

        function changed() {
            try {
                if (storage) storage.setItem(STORAGE_KEY, JSON.stringify({ devices: state.devices, selected: state.selected }));
            } catch (error) {
                /* The list still works for this visit. */
            }
            listeners.forEach(function (listener) { listener(); });
        }

        function find(id) {
            return state.devices.find(function (device) { return device.id === id; }) || null;
        }

        function selected() {
            return find(state.selected);
        }

        /* `base` if no remembered X8 has that name, or `base` with the first free number
           from 2. With no base: "X8" with the first free number from 1. */
        function freeName(base) {
            const taken = function (name) { return state.devices.some(function (device) { return device.name === name; }); };
            const stem = (base || '').trim().slice(0, NAME_LENGTH - 4);
            if (stem !== '' && !taken(stem)) return stem;
            for (let number = stem === '' ? 1 : 2; ; number += 1) {
                const name = (stem === '' ? 'X8' : stem) + ' ' + number;
                if (!taken(name)) return name;
            }
        }

        /* Remembers a new X8 and selects it. Every part of `details` is optional. */
        function add(details) {
            const given = details || {};
            const device = { id: state.nextId, name: freeName(given.name), code: given.code || '', bluetoothId: given.bluetoothId || null, bluetoothName: given.bluetoothName || '' };
            state.nextId += 1;
            state.devices.push(device);
            state.selected = device.id;
            changed();
            return device;
        }

        /* An empty name keeps the name it had. */
        function rename(id, name) {
            const device = find(id);
            const trimmed = String(name).trim().slice(0, NAME_LENGTH);
            if (!device || trimmed === '' || trimmed === device.name) return;
            device.name = trimmed;
            changed();
        }

        /* Forgetting the selected X8 selects the one after it, or the one before. */
        function forget(id) {
            const at = state.devices.findIndex(function (device) { return device.id === id; });
            if (at < 0) return;
            state.devices.splice(at, 1);
            if (state.selected === id) {
                const next = state.devices[at] || state.devices[at - 1] || null;
                state.selected = next ? next.id : null;
            }
            changed();
        }

        function select(id) {
            if (!find(id) || state.selected === id) return;
            state.selected = id;
            changed();
        }

        function setCode(id, code) {
            const device = find(id);
            if (!device || device.code === code) return;
            device.code = code;
            changed();
        }

        function findByBluetoothId(bluetoothId) {
            return state.devices.find(function (device) { return device.bluetoothId === bluetoothId; }) || null;
        }

        function findByCode(code) {
            const digits = digitsOf(code);
            if (digits === null) return null;
            return state.devices.find(function (device) { return digitsOf(device.code) === digits; }) || null;
        }

        /* A code that came with the X8's QR code. In this order:
           1. An X8 that already has the code is selected.
           2. The selected X8 takes the code if it has none.
           3. Otherwise a new X8 is added with the code.
           Returns the X8, now selected. */
        function takeScannedCode(code) {
            const known = findByCode(code);
            if (known) {
                select(known.id);
                return known;
            }
            const current = selected();
            if (current && digitsOf(current.code) === null) {
                setCode(current.id, code);
                return current;
            }
            return add({ code: code });
        }

        /* After a Bluetooth connection to the device `bluetoothId`, named `bluetoothName`.
           In this order:
           1. An X8 that already has the id is selected.
           2. The selected X8 takes the id if it has none.
           3. Otherwise a new X8 is added, named after the device.
           Returns the X8, now selected. */
        function takeBluetoothDevice(bluetoothId, bluetoothName) {
            const known = findByBluetoothId(bluetoothId);
            const name = String(bluetoothName || '');
            if (known) {
                /* The list did not always keep the device's own name. */
                const renamed = name !== '' && known.bluetoothName !== name;
                if (renamed) known.bluetoothName = name;
                if (state.selected !== known.id) select(known.id);
                else if (renamed) changed();
                return known;
            }
            const current = selected();
            if (current && current.bluetoothId === null) {
                current.bluetoothId = bluetoothId;
                current.bluetoothName = name;
                changed();
                return current;
            }
            return add({ name: name, bluetoothId: bluetoothId, bluetoothName: name });
        }

        /* The device id is no use any more, for example after the browser forgot it. */
        function clearBluetoothId(id) {
            const device = find(id);
            if (!device || device.bluetoothId === null) return;
            device.bluetoothId = null;
            device.bluetoothName = '';
            changed();
        }

        const migrated = stored === null && digitsOf(legacyCode) !== null;
        if (migrated) add({ code: String(legacyCode).trim() });

        return {
            /* True when `legacyCode` became the first X8, so the caller can drop its copy. */
            migrated: migrated,
            list: function () { return state.devices.slice(); },
            selected: selected,
            add: add, rename: rename, forget: forget, select: select, setCode: setCode,
            findByBluetoothId: findByBluetoothId, findByCode: findByCode,
            takeScannedCode: takeScannedCode, takeBluetoothDevice: takeBluetoothDevice, clearBluetoothId: clearBluetoothId,
            /* `listener()` is called after each change. */
            onChange: function (listener) { listeners.push(listener); }
        };
    }

    root.X8Devices = { STORAGE_KEY: STORAGE_KEY, NAME_LENGTH: NAME_LENGTH, read: read, open: open };
}(typeof window === 'undefined' ? globalThis : window));
