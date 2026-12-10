'use strict';

/* Favourites: named sets of BAT DETECTOR's settings that this browser remembers, for the X8
   Bluetooth tab (x8_bt_bat_settings.js). They are called favourites because the X8 has a
   PRESET feature of its own, which is something else. Each favourite has a name the user
   gives and the values of the bat settings at the time it was saved, by the settings'
   numbers (x8_bt.js: BAT_SETTING). They are kept in localStorage under one key, as the
   remembered X8s are (x8_devices.js). A browser that refuses storage still gets a working
   list, which lasts until the page is closed. tools/test_x8_favourites.mjs tests this file. */
(function (root) {
    const STORAGE_KEY = 'x8-bat-favourites';
    const NAME_LENGTH = 30;

    /* A favourite's values from stored data: whole numbers from 0 to 65535, by setting
       numbers from 0 to 255. Anything else is left out. */
    function cleanValues(values) {
        const clean = {};
        if (values === null || typeof values !== 'object') return clean;
        Object.keys(values).forEach(function (key) {
            const number = Number(key);
            const value = values[key];
            if (!Number.isInteger(number) || number < 0 || number > 255 || String(number) !== key) return;
            if (!Number.isInteger(value) || value < 0 || value > 65535) return;
            clean[number] = value;
        });
        return clean;
    }

    /* The list from stored text, or an empty one when the text is missing or is not such a list. */
    function read(text) {
        let stored = null;
        try {
            stored = JSON.parse(text);
        } catch (error) {
            /* Not JSON: the same as nothing stored. */
        }
        const state = { favourites: [], nextId: 1 };
        if (stored === null || typeof stored !== 'object' || !Array.isArray(stored.favourites)) return state;
        stored.favourites.forEach(function (favourite) {
            if (favourite === null || typeof favourite !== 'object' || !Number.isInteger(favourite.id) || favourite.id < 1) return;
            if (typeof favourite.name !== 'string' || favourite.name.trim() === '') return;
            const name = favourite.name.trim().slice(0, NAME_LENGTH);
            if (state.favourites.some(function (kept) { return kept.id === favourite.id || kept.name === name; })) return;
            state.favourites.push({ id: favourite.id, name: name, values: cleanValues(favourite.values) });
            state.nextId = Math.max(state.nextId, favourite.id + 1);
        });
        return state;
    }

    /* What applying a favourite would do. `saved` is the favourite's values and `current` the
       X8's, both by setting number. `settable(number, value)` says whether this X8 can be
       set to that value now. Returns { changes, skipped }:
         changes  [{ number, from, to }], lowest number first, for each settable setting
                  whose value on the X8 differs
         skipped  the numbers of the favourite's settings that this X8 cannot be set to */
    function changes(saved, current, settable) {
        const result = { changes: [], skipped: [] };
        Object.keys(saved).map(Number).sort(function (a, b) { return a - b; }).forEach(function (number) {
            if (!settable(number, saved[number])) result.skipped.push(number);
            else if (current[number] !== saved[number]) result.changes.push({ number: number, from: current[number], to: saved[number] });
        });
        return result;
    }

    /* Opens the list kept in `storage` (localStorage, or null for none). */
    function open(storage) {
        let stored = null;
        try {
            stored = storage ? storage.getItem(STORAGE_KEY) : null;
        } catch (error) {
            /* Private windows can refuse storage. */
        }
        let state = read(stored);
        const listeners = [];

        function text() {
            return JSON.stringify({ favourites: state.favourites });
        }

        function changed() {
            try {
                if (storage) storage.setItem(STORAGE_KEY, text());
            } catch (error) {
                /* The list still works for this visit. */
            }
            listeners.forEach(function (listener) { listener(); });
        }

        function find(id) {
            return state.favourites.find(function (favourite) { return favourite.id === id; }) || null;
        }

        function findByName(name) {
            const trimmed = String(name).trim().slice(0, NAME_LENGTH);
            return state.favourites.find(function (favourite) { return favourite.name === trimmed; }) || null;
        }

        /* "Favourite" with the first number from 1 that no favourite's name has. */
        function freeName() {
            for (let number = 1; ; number += 1) {
                if (!findByName('Favourite ' + number)) return 'Favourite ' + number;
            }
        }

        /* Stores `values` under `name`. A favourite that already has the name gets the new
           values and keeps its place in the list. An empty name gives null and stores
           nothing. Returns { favourite, replaced }: `replaced` is true when a favourite
           already had the name. */
        function save(name, values) {
            const trimmed = String(name).trim().slice(0, NAME_LENGTH);
            if (trimmed === '') return null;
            const known = findByName(trimmed);
            if (known) {
                known.values = cleanValues(values);
                changed();
                return { favourite: known, replaced: true };
            }
            const favourite = { id: state.nextId, name: trimmed, values: cleanValues(values) };
            state.nextId += 1;
            state.favourites.push(favourite);
            changed();
            return { favourite: favourite, replaced: false };
        }

        /* True when the favourite now has the name. False for an empty name, and for a name
           that another favourite has. */
        function rename(id, name) {
            const favourite = find(id);
            const trimmed = String(name).trim().slice(0, NAME_LENGTH);
            if (!favourite || trimmed === '') return false;
            if (trimmed === favourite.name) return true;
            if (findByName(trimmed)) return false;
            favourite.name = trimmed;
            changed();
            return true;
        }

        function remove(id) {
            const at = state.favourites.findIndex(function (favourite) { return favourite.id === id; });
            if (at < 0) return;
            state.favourites.splice(at, 1);
            changed();
        }

        /* snapshot() gives the whole list as text, and restore(text) puts that list back:
           for undoing a delete, or a save over a favourite of the same name. */
        function restore(snapshot) {
            const next = read(snapshot);
            next.nextId = Math.max(next.nextId, state.nextId);
            state = next;
            changed();
        }

        return {
            list: function () { return state.favourites.map(function (favourite) { return { id: favourite.id, name: favourite.name, values: Object.assign({}, favourite.values) }; }); },
            find: find, findByName: findByName, freeName: freeName,
            save: save, rename: rename, remove: remove,
            snapshot: text, restore: restore,
            /* `listener()` is called after each change. */
            onChange: function (listener) { listeners.push(listener); }
        };
    }

    root.X8Favourites = { STORAGE_KEY: STORAGE_KEY, NAME_LENGTH: NAME_LENGTH, read: read, changes: changes, open: open };
}(typeof window === 'undefined' ? globalThis : window));
