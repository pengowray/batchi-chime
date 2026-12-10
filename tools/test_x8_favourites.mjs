#!/usr/bin/env node
// Tests for x8_favourites.js, the list of favourites (named sets of the bat settings). Needs only Node:
//
//   node --test tools/test_x8_favourites.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const modulePath = new URL('../x8_favourites.js', import.meta.url);
vm.runInThisContext(readFileSync(modulePath, 'utf8'), { filename: modulePath.pathname });
const F = globalThis.X8Favourites;

// What the page uses of localStorage.
function storage(initial) {
    const items = new Map(Object.entries(initial || {}));
    return {
        getItem: (key) => items.has(key) ? items.get(key) : null,
        setItem: (key, value) => { items.set(key, String(value)); },
        stored: () => JSON.parse(items.get(F.STORAGE_KEY))
    };
}
const names = (store) => store.list().map((favourite) => favourite.name);

test('with nothing stored the list is empty, and the first free name is Favourite 1', () => {
    const store = F.open(storage());
    assert.deepEqual(store.list(), []);
    assert.equal(store.freeName(), 'Favourite 1');
});

test('a saved favourite is stored with its values, and is there when the list is opened again', () => {
    const kept = storage();
    const store = F.open(kept);
    const result = store.save('  Survey  ', { 3: 1, 33: 2, 39: 4 });
    assert.deepEqual(result, { favourite: { id: 1, name: 'Survey', values: { 3: 1, 33: 2, 39: 4 } }, replaced: false });
    assert.deepEqual(kept.stored(), { favourites: [{ id: 1, name: 'Survey', values: { 3: 1, 33: 2, 39: 4 } }] });
    assert.deepEqual(F.open(kept).list(), [{ id: 1, name: 'Survey', values: { 3: 1, 33: 2, 39: 4 } }]);
});

test('saving under a name that a favourite has replaces its values and keeps its place', () => {
    const store = F.open(storage());
    store.save('Survey', { 3: 1 });
    store.save('Demo', { 3: 0 });
    const result = store.save('Survey', { 3: 0, 4: 1 });
    assert.equal(result.replaced, true);
    assert.deepEqual(store.list(), [{ id: 1, name: 'Survey', values: { 3: 0, 4: 1 } }, { id: 2, name: 'Demo', values: { 3: 0 } }]);
});

test('an empty name stores nothing, and a long name is cut to 30 characters', () => {
    const store = F.open(storage());
    assert.equal(store.save('   ', { 3: 1 }), null);
    assert.deepEqual(store.list(), []);
    assert.equal(store.save('x'.repeat(40), {}).favourite.name.length, 30);
});

test('the first free name skips the numbers in use', () => {
    const store = F.open(storage());
    store.save('Favourite 1', {});
    store.save('Favourite 3', {});
    assert.equal(store.freeName(), 'Favourite 2');
});

test('rename refuses an empty name and a name that another favourite has', () => {
    const store = F.open(storage());
    store.save('Survey', {});
    store.save('Demo', {});
    assert.equal(store.rename(2, 'Survey'), false);
    assert.equal(store.rename(2, '  '), false);
    assert.equal(store.rename(2, 'Demo'), true);
    assert.equal(store.rename(2, 'Demo night'), true);
    assert.equal(store.rename(9, 'Other'), false);
    assert.deepEqual(names(store), ['Survey', 'Demo night']);
});

test('a removed favourite comes back, in its place, when the list from before is restored', () => {
    const kept = storage();
    const store = F.open(kept);
    store.save('Survey', { 3: 1 });
    store.save('Demo', { 3: 0 });
    store.save('Walk', { 4: 1 });
    const before = store.snapshot();
    store.remove(2);
    assert.deepEqual(names(store), ['Survey', 'Walk']);
    store.restore(before);
    assert.deepEqual(names(store), ['Survey', 'Demo', 'Walk']);
    assert.deepEqual(kept.stored().favourites.map((favourite) => favourite.id), [1, 2, 3]);
    // A favourite saved after the restore does not get the id of an earlier one.
    assert.equal(store.save('New', {}).favourite.id, 4);
});

test('a listener is called after each change, and list() gives copies', () => {
    const store = F.open(storage());
    let calls = 0;
    store.onChange(() => { calls += 1; });
    store.save('Survey', { 3: 1 });
    store.rename(1, 'Field');
    store.remove(1);
    assert.equal(calls, 3);
    store.save('Demo', { 3: 1 });
    store.list()[0].values[3] = 0;
    assert.equal(store.list()[0].values[3], 1);
});

test('stored text that is not a list of favourites gives an empty list, and bad entries are left out', () => {
    assert.deepEqual(F.read('not json').favourites, []);
    assert.deepEqual(F.read('{"favourites": 3}').favourites, []);
    const state = F.read(JSON.stringify({ favourites: [
        { id: 1, name: 'Survey', values: { 3: 1, 300: 1, x: 2, 35: 70000, 36: 1.5, 39: -1, 4: 0 } },
        { id: 1, name: 'Same id', values: {} },
        { id: 2, name: 'Survey', values: {} },
        { id: 0, name: 'No id', values: {} },
        { id: 3, name: '  ', values: {} },
        null,
        { id: 4, name: 'No values' }
    ] }));
    assert.deepEqual(state.favourites, [{ id: 1, name: 'Survey', values: { 3: 1, 4: 0 } }, { id: 4, name: 'No values', values: {} }]);
    assert.equal(state.nextId, 5);
});

test('a browser that refuses storage still gets a working list', () => {
    const refusing = { getItem: () => { throw new Error('refused'); }, setItem: () => { throw new Error('refused'); } };
    const store = F.open(refusing);
    store.save('Survey', { 3: 1 });
    assert.deepEqual(names(store), ['Survey']);
    assert.deepEqual(names(F.open(null)), []);
});

test('changes lists the settings that differ, lowest number first, and the ones the X8 cannot be set to', () => {
    const saved = { 39: 4, 3: 1, 4: 0, 18: 1, 34: 5, 33: 2 };
    const current = { 3: 0, 4: 0, 18: 0, 33: 1, 34: 3, 39: 2 };
    // Not setting 18, and not the value 5 of setting 34.
    const settable = (number, value) => number !== 18 && !(number === 34 && value === 5);
    assert.deepEqual(F.changes(saved, current, settable), {
        changes: [{ number: 3, from: 0, to: 1 }, { number: 33, from: 1, to: 2 }, { number: 39, from: 2, to: 4 }],
        skipped: [18, 34]
    });
    assert.deepEqual(F.changes({ 3: 0, 4: 0 }, current, settable), { changes: [], skipped: [] });
});

test('two open copies of the page keep each other\'s favourites, and give them different ids', () => {
    const kept = storage();
    const first = F.open(kept);
    const second = F.open(kept);
    first.save('Survey', { 3: 1 });
    second.save('Demo', { 3: 0 });
    assert.deepEqual(kept.stored().favourites.map((favourite) => [favourite.id, favourite.name]), [[1, 'Survey'], [2, 'Demo']]);
    // The first copy still shows its old list, and its next change is made to the stored one.
    assert.equal(first.rename(1, 'Demo'), false);
    first.remove(1);
    assert.deepEqual(kept.stored().favourites.map((favourite) => favourite.name), ['Demo']);
    assert.deepEqual(names(first), ['Demo']);
    // An id that was given out is not given again.
    second.remove(2);
    assert.equal(first.save('Later', {}).favourite.id, 3);
});

test('a change that the browser reports from another tab is taken, and the listeners are told', () => {
    const kept = storage();
    let report = null;
    const store = F.open(kept, { addEventListener: (type, listener) => { if (type === 'storage') report = listener; } });
    let told = 0;
    store.onChange(() => { told += 1; });
    F.open(kept).save('Survey', { 3: 1 });
    report({ key: 'something-else' });
    assert.deepEqual([names(store), told], [[], 0]);
    report({ key: F.STORAGE_KEY });
    assert.deepEqual([names(store), told], [['Survey'], 1]);
});

test('a storage that reads and refuses to write does not empty the list', () => {
    const store = F.open({ getItem: () => null, setItem: () => { throw new Error('full'); } });
    store.save('Survey', { 3: 1 });
    store.save('Demo', { 3: 0 });
    assert.deepEqual(names(store), ['Survey', 'Demo']);
});

test('undoPlan sets back what the Apply changed and what still has the value the Apply left', () => {
    const before = { 3: 0, 4: 0, 33: 1, 34: 3, 35: 450, 36: 20 };
    const after = { 3: 1, 4: 1, 33: 2, 34: 0, 35: 450, 36: 25 };
    const all = () => true;
    // Setting 4 was changed again after the Apply, and 35 was never changed by it.
    assert.deepEqual(F.undoPlan([33, 3, 4, 35, 36, 3], before, after, { 3: 1, 4: 0, 33: 2, 34: 0, 35: 520, 36: 25 }, all, null), {
        targets: [{ number: 3, to: 0 }, { number: 33, to: 1 }, { number: 36, to: 20 }], unset: [], since: []
    });
    // Setting 33 was changed after the Apply to a third value: Undo leaves it and names it.
    assert.deepEqual(F.undoPlan([3, 33], before, after, { 3: 1, 33: 0 }, all, null), { targets: [{ number: 3, to: 0 }], unset: [], since: [33] });
    // 35 was moved by hand to a value, then the Apply left it: still not undone.
    assert.deepEqual(F.undoPlan([35], before, after, { 35: 450 }, all, null), { targets: [], unset: [], since: [] });
    // A setting already set back by a stopped Undo is not set again.
    assert.deepEqual(F.undoPlan([3, 33], before, after, { 3: 0, 33: 2 }, all, null).targets, [{ number: 33, to: 1 }]);
});

test('undoPlan names the settings that cannot be set back, and includes the one that got no answer', () => {
    const before = { 3: 0, 34: 3, 33: 1 };
    const after = { 3: 1, 34: 0, 33: 1 };
    const settable = (number, value) => !(number === 34 && value === 3);
    assert.deepEqual(F.undoPlan([3, 34], before, after, { 3: 1, 34: 0, 33: 1 }, settable, null), { targets: [{ number: 3, to: 0 }], unset: [34], since: [] });
    // 33 was asked for and got no answer: the page's value for it may be old.
    assert.deepEqual(F.undoPlan([3, 33], before, after, { 3: 1, 33: 1 }, settable, 33).targets, [{ number: 3, to: 0 }, { number: 33, to: 1 }]);
});
