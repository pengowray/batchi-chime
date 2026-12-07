#!/usr/bin/env node
// Tests for x8_devices.js, the list of remembered X8s. Needs only Node:
//
//   node --test tools/test_x8_devices.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const modulePath = new URL('../x8_devices.js', import.meta.url);
vm.runInThisContext(readFileSync(modulePath, 'utf8'), { filename: modulePath.pathname });
const D = globalThis.X8Devices;

// What the page uses of localStorage.
function storage(initial) {
    const items = new Map(Object.entries(initial || {}));
    return {
        getItem: (key) => items.has(key) ? items.get(key) : null,
        setItem: (key, value) => { items.set(key, String(value)); },
        stored: () => JSON.parse(items.get(D.STORAGE_KEY))
    };
}
const names = (store) => store.list().map((device) => device.name);

test('with nothing stored the list is empty and nothing is selected', () => {
    const store = D.open(storage());
    assert.deepEqual(store.list(), []);
    assert.equal(store.selected(), null);
    assert.equal(store.migrated, false);
});

test('an added X8 is selected, and is named X8 with the first free number', () => {
    const store = D.open(storage());
    const first = store.add();
    assert.deepEqual(first, { id: 1, name: 'X8 1', code: '', bluetoothId: null, bluetoothName: '' });
    store.add();
    store.add({ name: 'Pengo\'s X8', code: '493 817' });
    assert.deepEqual(names(store), ['X8 1', 'X8 2', 'Pengo\'s X8']);
    assert.equal(store.selected().name, 'Pengo\'s X8');
    store.forget(1);
    assert.equal(store.add().name, 'X8 1');
});

test('a name already in use gets a number from 2', () => {
    const store = D.open(storage());
    store.add({ name: 'Portacapture X8' });
    assert.equal(store.add({ name: 'Portacapture X8' }).name, 'Portacapture X8 2');
    assert.equal(store.add({ name: 'Portacapture X8' }).name, 'Portacapture X8 3');
});

test('the list is stored at each change and read back', () => {
    const kept = storage();
    const store = D.open(kept);
    store.add({ name: 'A', code: '123456' });
    store.add({ name: 'B' });
    store.select(1);
    assert.deepEqual(kept.stored(), {
        devices: [{ id: 1, name: 'A', code: '123456', bluetoothId: null, bluetoothName: '' }, { id: 2, name: 'B', code: '', bluetoothId: null, bluetoothName: '' }],
        selected: 1
    });
    const again = D.open(kept);
    assert.deepEqual(names(again), ['A', 'B']);
    assert.equal(again.selected().name, 'A');
    assert.equal(again.add().id, 3);
});

test('rename trims the name, limits it to 30 characters and ignores an empty one', () => {
    const store = D.open(storage());
    const device = store.add();
    store.rename(device.id, '  Pengo\'s X8  ');
    assert.equal(store.selected().name, 'Pengo\'s X8');
    store.rename(device.id, '   ');
    assert.equal(store.selected().name, 'Pengo\'s X8');
    store.rename(device.id, 'x'.repeat(40));
    assert.equal(store.selected().name.length, 30);
});

test('forgetting the selected X8 selects the next one, then the one before, then none', () => {
    const store = D.open(storage());
    ['A', 'B', 'C'].forEach((name) => store.add({ name }));
    store.select(2);
    store.forget(2);
    assert.equal(store.selected().name, 'C');
    store.forget(3);
    assert.equal(store.selected().name, 'A');
    store.forget(1);
    assert.equal(store.selected(), null);
    assert.deepEqual(store.list(), []);
});

test('forgetting another X8 keeps the selection', () => {
    const store = D.open(storage());
    ['A', 'B'].forEach((name) => store.add({ name }));
    store.forget(1);
    assert.equal(store.selected().name, 'B');
});

test('setCode keeps the field\'s text, and findByCode compares the 6 digits', () => {
    const store = D.open(storage());
    const device = store.add();
    store.setCode(device.id, '493 8');
    assert.equal(store.selected().code, '493 8');
    assert.equal(store.findByCode('4938'), null);
    store.setCode(device.id, '493 817');
    assert.equal(store.findByCode('493817').id, device.id);
    assert.equal(store.findByCode('000000'), null);
});

test('a scanned code selects the X8 that has it', () => {
    const store = D.open(storage());
    store.add({ name: 'A', code: '111 111' });
    store.add({ name: 'B', code: '222222' });
    assert.equal(store.takeScannedCode('111111').name, 'A');
    assert.equal(store.selected().name, 'A');
    assert.equal(store.list().length, 2);
});

test('a scanned code goes to the selected X8 when it has no whole code', () => {
    const store = D.open(storage());
    store.add({ name: 'A', code: '12' });
    assert.equal(store.takeScannedCode('493 817').name, 'A');
    assert.equal(store.selected().code, '493 817');
});

test('a scanned code adds an X8 when the selected one has another code, or there is none', () => {
    const empty = D.open(storage());
    assert.deepEqual(empty.takeScannedCode('493 817'), { id: 1, name: 'X8 1', code: '493 817', bluetoothId: null, bluetoothName: '' });
    const store = D.open(storage());
    store.add({ name: 'A', code: '111111' });
    assert.equal(store.takeScannedCode('493 817').name, 'X8 1');
    assert.deepEqual(names(store), ['A', 'X8 1']);
    assert.equal(store.selected().code, '493 817');
    assert.equal(store.list()[0].code, '111111');
});

test('a connected Bluetooth device selects the X8 that has its id', () => {
    const store = D.open(storage());
    store.add({ name: 'A', bluetoothId: 'aaa' });
    store.add({ name: 'B' });
    assert.equal(store.takeBluetoothDevice('aaa', 'Portacapture X8').name, 'A');
    assert.equal(store.selected().name, 'A');
    assert.equal(store.list()[1].bluetoothId, null);
});

test('a connected Bluetooth device goes to the selected X8 when it has none', () => {
    const kept = storage();
    const store = D.open(kept);
    store.add({ name: 'Pengo\'s X8', code: '493 817' });
    assert.equal(store.takeBluetoothDevice('aaa', 'Portacapture X8').name, 'Pengo\'s X8');
    assert.deepEqual(kept.stored().devices[0], { id: 1, name: 'Pengo\'s X8', code: '493 817', bluetoothId: 'aaa', bluetoothName: 'Portacapture X8' });
    assert.equal(store.findByBluetoothId('aaa').id, 1);
    assert.equal(store.findByBluetoothId('bbb'), null);
});

test('a connected Bluetooth device adds an X8 named after it when the selected one has another, or there is none', () => {
    const store = D.open(storage());
    assert.equal(store.takeBluetoothDevice('aaa', 'Portacapture X8').name, 'Portacapture X8');
    assert.equal(store.takeBluetoothDevice('bbb', 'Portacapture X8').name, 'Portacapture X8 2');
    assert.equal(store.takeBluetoothDevice('ccc', '').name, 'X8 1');
    assert.equal(store.list().length, 3);
    store.clearBluetoothId(1);
    assert.equal(store.findByBluetoothId('aaa'), null);
});

test('the one Remote code kept before this list becomes the first X8', () => {
    const kept = storage();
    const store = D.open(kept, '493 817');
    assert.equal(store.migrated, true);
    assert.deepEqual(store.list(), [{ id: 1, name: 'X8 1', code: '493 817', bluetoothId: null, bluetoothName: '' }]);
    assert.equal(store.selected().id, 1);
    // Not again on the next visit, also after that X8 is forgotten.
    store.forget(1);
    assert.equal(D.open(kept, '493 817').migrated, false);
    assert.deepEqual(D.open(kept, '493 817').list(), []);
});

test('an earlier code that is not 6 digits is not made into an X8', () => {
    for (const code of [undefined, '', '493', 'abc def', 493817.5]) {
        const store = D.open(storage(), code);
        assert.equal(store.migrated, false);
        assert.deepEqual(store.list(), []);
    }
});

test('stored text that is not a list of X8s gives an empty list', () => {
    for (const text of ['', 'not json', '[]', '{"devices":5}', 'null']) {
        assert.deepEqual(D.read(text), { devices: [], selected: null, nextId: 1 });
    }
    const state = D.read(JSON.stringify({
        devices: [{ id: 2, name: 'A' }, { id: 2, name: 'again' }, { id: 'x', name: 'B' }, { id: 4, name: ' ' }, null, { id: 7, name: 'C', code: 5, bluetoothId: '' }],
        selected: 99
    }));
    assert.deepEqual(state.devices, [{ id: 2, name: 'A', code: '', bluetoothId: null, bluetoothName: '' }, { id: 7, name: 'C', code: '', bluetoothId: null, bluetoothName: '' }]);
    assert.equal(state.selected, 2);
    assert.equal(state.nextId, 8);
});

test('a browser with no storage, or storage that throws, still gets a working list', () => {
    const none = D.open(null);
    none.add();
    assert.equal(none.selected().name, 'X8 1');
    const broken = D.open({ getItem: () => { throw new Error('refused'); }, setItem: () => { throw new Error('refused'); } }, '493817');
    assert.equal(broken.selected().code, '493817');
    broken.rename(1, 'A');
    assert.equal(broken.selected().name, 'A');
});

test('listeners hear each change, and not a call that changes nothing', () => {
    const store = D.open(storage());
    let calls = 0;
    store.onChange(() => { calls += 1; });
    const device = store.add();
    store.rename(device.id, 'A');
    store.rename(device.id, 'A');
    store.select(device.id);
    store.setCode(device.id, '');
    store.setCode(device.id, '1');
    assert.equal(calls, 3);
});

test('the name of a Bluetooth device is kept, also for an X8 stored before names were', () => {
    const kept = storage({ [D.STORAGE_KEY]: JSON.stringify({ devices: [{ id: 1, name: 'A', code: '', bluetoothId: 'aaa' }], selected: 1 }) });
    const store = D.open(kept, undefined);
    assert.equal(store.selected().bluetoothName, '');
    store.takeBluetoothDevice('aaa', 'Portacapture X8');
    assert.equal(store.selected().bluetoothName, 'Portacapture X8');
    assert.equal(kept.stored().devices[0].bluetoothName, 'Portacapture X8');
    store.clearBluetoothId(1);
    assert.equal(store.selected().bluetoothName, '');
});
