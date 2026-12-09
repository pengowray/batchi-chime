'use strict';

/* The X8 screen group of the X8 Bluetooth tab: a picture of the X8's screen, which is also where
   to touch it. With the checkbox on, a press, a drag and a lift on the picture are sent as a finger
   on the screen, and a new picture is read after the lift. The checkbox is off when the page loads
   and after each disconnect, so a finger that scrolls the page over the picture touches nothing.
   The picture and the touches need bat firmware B305 or later with Remote code on, because a
   touch can do everything that a finger can. From B315 the group also has a button that turns the
   X8's backlight off and on, which needs no Remote code. That button has not been used with a real X8.

   x8_bt_tab.js calls X8BluetoothScreen.setUp once. Pictures and taps have been used with a real X8:
   a picture takes 4 to 9 s. */
(function () {
    const B = window.X8Bluetooth;

    const TEXT = {
        heading: 'X8 screen',
        lightOff: 'Turn X8 screen off',
        lightOn: 'Turn X8 screen on',
        lightSilent: function (name) { return name + ': no answer from the X8. Not changed.'; },
        lightRefused: function (name, reason) { return name + ': the X8 refused (' + reason + ').'; },
        refresh: 'Refresh',
        touches: 'Send taps and drags on the picture to the X8',
        picture: 'The X8’s screen',
        needsCode: 'To see the X8\u2019s screen here, turn on Remote code on the X8 (SETTINGS, Phone tab).',
        reading: function (percent) { return 'Reading the screen: ' + percent + '%'; },
        read: function (time) { return 'Picture read at ' + time; },
        testing: 'Locked until the CPU test ends.',
        silent: 'The X8 stopped answering.',
        touchFailed: 'Touch not sent. The connection to the X8 failed.'
    };

    const PIXELS = B.SCREEN.WIDTH * B.SCREEN.HEIGHT;
    /* How many packets to ask for at a time: the most the X8 sends. It takes about 10 requests
       a second, so more in each answer is faster. */
    const PACKETS = 8;
    const REPLY_WAIT_MS = 2000;
    const TRIES = 4;
    /* Between two touches of a drag. The X8 takes about 10 packets a second. */
    const DRAG_MS = 120;
    /* From a lift to the next picture, for the X8 to draw what the touch changed. */
    const AFTER_TOUCH_MS = 400;

    function make(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    /* `request(bytes, match, ms)` and `send(bytes)` are the tab's. Returns { show(status, testing),
       reset() }. */
    function setUp(container, request, send) {
        let status = null;
        let testing = false;
        /* Counts up to end a picture that is being read: a later one, or a disconnect. */
        let reading = 0;
        let down = null;
        let afterTouch = null;

        const group = make('details', 'menu');
        group.append(make('summary', '', TEXT.heading));
        /* The backlight button is above the part that needs the Remote code, and shows without it.
           `lightOff` is what the X8's status said last, or its answer to a press. */
        let lightOff = false;
        let lightBusy = false;
        const lightBar = make('div', 'screen-bar');
        const light = make('button', 'plain');
        light.type = 'button';
        const lightNote = make('p', 'hint error');
        lightNote.setAttribute('role', 'status');
        lightBar.append(light, lightNote);
        const needsCode = make('p', 'hint', TEXT.needsCode);
        const body = make('div', 'x8-screen');
        const canvas = make('canvas');
        canvas.width = B.SCREEN.WIDTH;
        canvas.height = B.SCREEN.HEIGHT;
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', TEXT.picture);
        const bar = make('div', 'screen-bar');
        const refresh = make('button', 'plain', TEXT.refresh);
        refresh.type = 'button';
        const state = make('p', 'hint');
        state.setAttribute('role', 'status');
        bar.append(refresh, state);
        const touches = make('label', 'check');
        const touchesOn = make('input');
        touchesOn.type = 'checkbox';
        touches.append(touchesOn, ' ' + TEXT.touches);
        body.append(touches, canvas, bar);
        group.append(lightBar, needsCode, body);
        container.append(group);
        const context = canvas.getContext('2d');

        function say(text, error) {
            state.textContent = text;
            state.classList.toggle('error', Boolean(error));
        }

        function usable() {
            return status !== null && status.build >= B.PICTURE_BUILD && status.codeNeeded && !testing;
        }

        /* Draws a packet's pixels, which can start and end in the middle of a row. */
        function draw(first, pixels) {
            const top = Math.floor(first / B.SCREEN.WIDTH);
            const rows = Math.ceil((first + pixels.length) / B.SCREEN.WIDTH) - top;
            const image = context.getImageData(0, top, B.SCREEN.WIDTH, rows);
            const start = first - top * B.SCREEN.WIDTH;
            pixels.forEach(function (pixel, i) {
                const at = (start + i) * 4;
                image.data[at] = (pixel >> 11) * 255 / 31;
                image.data[at + 1] = (pixel >> 5 & 63) * 255 / 63;
                image.data[at + 2] = (pixel & 31) * 255 / 31;
                image.data[at + 3] = 255;
            });
            context.putImageData(image, 0, top);
        }

        /* Reads the whole screen, from the top. Packets that did not arrive are asked for again. */
        async function read() {
            clearTimeout(afterTouch);
            if (!group.open || !usable()) return;
            reading += 1;
            const mine = reading;
            let at = 0;
            let tries = 0;
            canvas.classList.remove('old');
            say(TEXT.reading(0));
            while (at < PIXELS) {
                const before = at;
                await request(B.picture(at, PACKETS), function (parsed) {
                    if (mine !== reading) return true;
                    if (parsed.type !== 'picture') return false;
                    if (parsed.first === at && parsed.pixels.length > 0) {
                        draw(at, parsed.pixels);
                        at += parsed.pixels.length;
                    }
                    return !parsed.more;
                }, REPLY_WAIT_MS);
                if (mine !== reading) return;
                tries = at > before ? 0 : tries + 1;
                if (tries === TRIES) {
                    canvas.classList.add('old');
                    say(TEXT.silent, true);
                    return;
                }
                if (at < PIXELS) say(TEXT.reading(Math.floor(at / PIXELS * 100)));
            }
            say(TEXT.read(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })));
        }

        function place(event) {
            const box = canvas.getBoundingClientRect();
            const within = function (at, size, pixels) { return Math.max(0, Math.min(pixels - 1, Math.floor(at / size * pixels))); };
            return [within(event.clientX - box.left, box.width, B.SCREEN.WIDTH), within(event.clientY - box.top, box.height, B.SCREEN.HEIGHT)];
        }

        function touch(at, pressed) {
            send(B.touch(at[0], at[1], pressed)).catch(function () { say(TEXT.touchFailed, true); });
        }

        canvas.addEventListener('pointerdown', function (event) {
            if (!usable() || !touchesOn.checked || down !== null || event.button !== 0) return;
            event.preventDefault();
            canvas.setPointerCapture(event.pointerId);
            /* The picture being read is out of date once the screen is touched. */
            reading += 1;
            clearTimeout(afterTouch);
            say('');
            down = { id: event.pointerId, at: place(event), sent: performance.now() };
            touch(down.at, true);
        });
        canvas.addEventListener('pointermove', function (event) {
            if (down === null || event.pointerId !== down.id) return;
            const at = place(event);
            if (performance.now() - down.sent < DRAG_MS || Math.hypot(at[0] - down.at[0], at[1] - down.at[1]) < 3) return;
            down.at = at;
            down.sent = performance.now();
            touch(at, true);
        });
        function lift(event) {
            if (down === null || event.pointerId !== down.id) return;
            down = null;
            touch(place(event), false);
            afterTouch = setTimeout(read, AFTER_TOUCH_MS);
        }
        canvas.addEventListener('pointerup', lift);
        canvas.addEventListener('pointercancel', lift);

        /* While locked, a drag over the picture scrolls the page as it does anywhere else. */
        function lock() {
            canvas.classList.toggle('locked', testing || !touchesOn.checked);
        }
        touchesOn.addEventListener('change', lock);
        refresh.addEventListener('click', read);
        group.addEventListener('toggle', function () {
            if (group.open) read();
            else reading += 1;
        });

        function showLight() {
            lightBar.hidden = status === null || status.build < B.PHONE_VOLUME_BUILD;
            const text = lightOff ? TEXT.lightOn : TEXT.lightOff;
            if (light.textContent !== text) light.textContent = text;
            light.disabled = testing || lightBusy;
        }
        light.addEventListener('click', async function () {
            const name = light.textContent;
            lightBusy = true;
            lightNote.textContent = '';
            showLight();
            const answer = await request(B.setBacklight(lightOff), function (parsed) {
                return parsed.type === 'bat-light' || (parsed.type === 'refused' && parsed.classByte === B.CLASS.SETTING && parsed.number === B.BAT.LIGHT);
            }, REPLY_WAIT_MS);
            lightBusy = false;
            if (status === null) return;
            if (answer === null) lightNote.textContent = TEXT.lightSilent(name);
            else if (answer.type === 'refused') lightNote.textContent = TEXT.lightRefused(name, answer.reason);
            else lightOff = !answer.on;
            showLight();
        });

        function show(newStatus, isTesting) {
            const was = usable();
            /* A CPU test also ends the reading of a picture, which would change its results. */
            if (isTesting && !testing) {
                reading += 1;
                clearTimeout(afterTouch);
                canvas.classList.add('old');
                say(TEXT.testing);
            }
            status = newStatus;
            testing = isTesting;
            /* A status that was on its way during a press is older than the press's answer. */
            if (status !== null && !lightBusy) lightOff = status.backlightOff;
            showLight();
            touchesOn.disabled = testing;
            lock();
            container.hidden = status === null || status.build < B.PICTURE_BUILD;
            needsCode.hidden = status !== null && status.codeNeeded;
            body.hidden = !needsCode.hidden;
            refresh.disabled = testing;
            /* A group that was open before the connection. */
            if (usable() && !was) read();
        }

        function reset() {
            reading += 1;
            down = null;
            clearTimeout(afterTouch);
            context.clearRect(0, 0, B.SCREEN.WIDTH, B.SCREEN.HEIGHT);
            canvas.classList.remove('old');
            say('');
            touchesOn.checked = false;
            lightBusy = false;
            lightNote.textContent = '';
            show(null, false);
        }

        reset();
        return { show: show, reset: reset };
    }

    window.X8BluetoothScreen = { setUp: setUp };
}());
