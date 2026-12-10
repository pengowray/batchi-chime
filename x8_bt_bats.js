'use strict';

/* Bat detections and the waterfall on the X8 Bluetooth tab, which bat firmware B298 and
   later sends when asked (x8_bt.js: batStream, and the 'bat-detection' and 'waterfall'
   packets). Two boxes choose what is asked for. They are kept in this browser: detections
   on and the waterfall off to begin with, because the waterfall is about 1.3 kB a second
   over a link whose speed has not been measured.

   Detections: the latest one in large text, with its range, length and level and how long
   ago it was; the few before it; and counts since connecting. A bat call's block is filled
   for its first seconds, which is the page's only signal: it makes no sound and does not
   vibrate.

   The waterfall is a canvas that the page draws itself, one column of the X8's to one CSS
   pixel, newest at the right. A charting library does not suit a scrolling raster. It is
   drawn only when columns arrive, and not while the page is hidden.

   The newest columns are drawn a second time, in a thin strip in the bar that stays in view
   while the tab scrolls, so a call shows from anywhere on the page. The strip has no axis:
   a press on it goes to the waterfall (x8_bt_tab.js). At its left end it has the frequency
   of its top and bottom edges, and a line marks 0 Hz, so a strip with no sound in it reads
   as a quiet plot.

   x8_bt_tab.js calls X8BluetoothBats.setUp once. */
(function () {
    const B = window.X8Bluetooth;

    const TEXT = {
        detections: 'Detections',
        waterfall: 'Waterfall',
        /* The headings of the X8's own last-call panel, in sentence case. */
        kind: function (kind) {
            const K = B.BAT_KIND;
            if (kind === K.BAT_CALL || kind === K.SINGLE) return 'Bat call';
            if (kind === K.TONE) return 'Steady tone';
            if (kind === K.AUDIBLE) return 'Audible sound';
            return 'Click or rustle';
        },
        kilohertz: function (hz) { return (hz / 1000).toFixed(1) + ' kHz'; },
        length: function (ms) { return (ms < 10 ? ms.toFixed(1) : String(Math.round(ms))) + ' ms'; },
        details: function (found) {
            return found.lowKhz + ' to ' + found.highKhz + ' kHz, ' + TEXT.length(found.lengthMs) + ', ' + found.decibels + ' dB above the floor';
        },
        ago: function (seconds) {
            if (seconds < 1) return 'now';
            return seconds < 60 ? Math.floor(seconds) + ' s ago' : Math.floor(seconds / 60) + ' min ago';
        },
        none: 'No detections yet',
        counts: function (bats, others) {
            return bats + (bats === 1 ? ' bat call, ' : ' bat calls, ') + others + (others === 1 ? ' other sound' : ' other sounds') + ' since connecting';
        },
        refused: 'Detections and the waterfall need later bat firmware.',
        canvas: 'Waterfall from the X8: frequency in kHz against time, newest at the right.',
        unit: 'kHz',
        quiet: 'quiet',
        loud: 'loud',
        rightEdge: 'now',
        /* At the left end of the strip in the bar: the frequency at its top edge and at its
           bottom edge, or the strip's name before the X8 has sent any of the waterfall. */
        stripEdge: function (hz) { return Math.round(hz / 1000) + ' kHz'; },
        stripWaiting: 'Waterfall',
        under: function (hz, seconds) { return TEXT.kilohertz(hz) + ', ' + seconds.toFixed(1) + ' s ago'; }
    };

    const STORAGE_KEY = 'x8bt-bat-watch';
    const LIST_LENGTH = 4;
    /* A bat call's block stays filled this long. */
    const FRESH_MS = 5000;
    /* The waterfall's height in CSS pixels, and the width kept for the frequency labels. */
    const PLOT_HEIGHT = 160;
    const GUTTER = 30;
    /* The height of the strip in the bar that stays in view, in CSS pixels. */
    const STRIP_HEIGHT = 24;
    /* The most columns kept, and the widest gap drawn for lost columns: a longer loss still
       shows as a gap, and does not push everything else off the canvas. */
    const KEEP_COLUMNS = 1200;
    const GAP_LIMIT = 75;

    /* One hue from light to dark on a light page, and from dark to light on a dark one, so
       that louder is always further from the background. Level 0 is the panel colour. */
    const RAMPS = {
        light: ['#ffffff', '#a9d4ee', '#3a97d0', '#005a8c', '#002238'],
        dark: ['#1c1c1c', '#0c3d5c', '#0b77ba', '#5fbdf5', '#e8f6ff']
    };

    function make(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function darkTheme() {
        const forced = document.documentElement.dataset.theme;
        if (forced === 'dark' || forced === 'light') return forced === 'dark';
        return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }

    /* 256 colours as the 32-bit pixels of an ImageData, for the ramp of the theme. */
    function palette(ramp) {
        const stops = ramp.map(function (hex) { return [1, 3, 5].map(function (at) { return parseInt(hex.slice(at, at + 2), 16); }); });
        const pixels = new Uint32Array(256);
        for (let level = 0; level < 256; level += 1) {
            const place = Math.min(level, 254) / 254 * (stops.length - 1);
            const from = stops[Math.min(Math.floor(place), stops.length - 2)];
            const to = stops[Math.min(Math.floor(place), stops.length - 2) + 1];
            const part = place - Math.min(Math.floor(place), stops.length - 2);
            const colour = from.map(function (value, i) { return Math.round(value + (to[i] - value) * part); });
            /* Little-endian ABGR, which every browser this page meets uses. */
            pixels[level] = (255 << 24) | (colour[2] << 16) | (colour[1] << 8) | colour[0];
        }
        return pixels;
    }

    /* `container` is the place for both blocks. `changed()` is called when a box is
       ticked or cleared. `strip` is the element in the bar for the newest part of the
       waterfall: it shows only while the Waterfall box is ticked.
       Returns { packet(parsed), reset(), refused(), wanted(), waterfall }: `waterfall` is
       the waterfall's element. */
    function setUp(container, changed, strip) {
        let saved = { detections: true, waterfall: false };
        try {
            const kept = JSON.parse(localStorage.getItem(STORAGE_KEY));
            if (kept && typeof kept === 'object') saved = { detections: kept.detections !== false, waterfall: kept.waterfall === true };
        } catch (error) {
            /* Private window, or nothing kept. */
        }

        /* The boxes */

        const choices = make('div', 'bat-choices');
        function box(key, text) {
            const label = make('label', 'check');
            const input = make('input');
            input.type = 'checkbox';
            input.checked = saved[key];
            input.addEventListener('change', function () {
                saved[key] = input.checked;
                try { localStorage.setItem(STORAGE_KEY, JSON.stringify(saved)); } catch (error) { /* Private window. */ }
                show();
                changed();
            });
            label.append(input, ' ' + text);
            choices.append(label);
        }
        box('detections', TEXT.detections);
        box('waterfall', TEXT.waterfall);
        const refusal = make('p', 'note', TEXT.refused);
        refusal.hidden = true;

        /* Detections */

        const heard = make('div', 'bat-heard');
        const latest = make('p', 'bat-latest');
        latest.setAttribute('role', 'status');
        const latestName = make('strong');
        const latestAge = make('span', 'bat-age');
        const latestDetails = make('span', 'bat-details');
        latest.append(latestName, latestAge, latestDetails);
        const earlier = make('table', 'bat-list');
        const counts = make('p', 'hint bat-counts');
        heard.append(latest, earlier, counts);

        /* Each is the parsed packet with `at`, the time it arrived. */
        let found = [];
        let batCount = 0;
        let otherCount = 0;
        let ageTimer = null;

        function isBat(detection) {
            return detection.kind === B.BAT_KIND.BAT_CALL || detection.kind === B.BAT_KIND.SINGLE;
        }

        function showAges() {
            const now = Date.now();
            if (found.length > 0) {
                const text = TEXT.ago((now - found[0].at) / 1000);
                if (latestAge.textContent !== text) latestAge.textContent = text;
                latest.classList.toggle('fresh', isBat(found[0]) && now - found[0].at < FRESH_MS);
            }
            Array.from(earlier.rows).forEach(function (row, i) {
                const text = TEXT.ago((now - found[i + 1].at) / 1000);
                if (row.cells[0].textContent !== text) row.cells[0].textContent = text;
            });
        }

        function showFound() {
            const first = found[0];
            latestName.textContent = first ? TEXT.kind(first.kind) + ' ' + TEXT.kilohertz(first.peakHz) : TEXT.none;
            latestDetails.textContent = first ? TEXT.details(first) : '';
            latestAge.textContent = '';
            latest.classList.toggle('empty', !first);
            latest.classList.remove('fresh');
            earlier.replaceChildren();
            found.slice(1).forEach(function (detection) {
                const row = earlier.insertRow();
                row.insertCell().textContent = '';
                row.insertCell().textContent = TEXT.kind(detection.kind);
                row.insertCell().textContent = TEXT.kilohertz(detection.peakHz);
                row.insertCell().textContent = TEXT.length(detection.lengthMs);
            });
            counts.textContent = TEXT.counts(batCount, otherCount);
            counts.hidden = !first;
            showAges();
            /* The ages are the only text that changes by itself, once a second. */
            if (first && ageTimer === null) ageTimer = setInterval(showAges, 1000);
            if (!first && ageTimer !== null) {
                clearInterval(ageTimer);
                ageTimer = null;
            }
        }

        /* The waterfall */

        const fall = make('div', 'fall');
        const canvas = make('canvas', 'fall-canvas');
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', TEXT.canvas);
        const foot = make('div', 'fall-foot');
        const leftEdge = make('span');
        const key = make('span', 'fall-key');
        const keyBar = make('span', 'fall-key-bar');
        key.append(TEXT.quiet + ' ', keyBar, ' ' + TEXT.loud);
        foot.append(leftEdge, key, make('span', '', TEXT.rightEdge));
        const under = make('p', 'fall-under');
        under.setAttribute('aria-live', 'off');
        fall.append(canvas, foot, under);

        /* The columns kept: a Uint8Array of levels from the top row down, or null where
           columns were lost. `total` counts every column since the connection began, so a
           detection can be put at the column that was newest when it arrived. */
        let columns = [];
        let total = 0;
        let layout = null; /* { rows, columnMs, topHz } from the latest packet */
        let lastNumber = null;
        let marks = [];
        let dirty = false;
        let frame = null;
        let pixels = palette(RAMPS[darkTheme() ? 'dark' : 'light']);
        const raster = document.createElement('canvas');
        const stripCanvas = make('canvas');
        stripCanvas.setAttribute('aria-hidden', 'true');
        strip.append(stripCanvas);

        /* The newest `shown` columns, one column to one pixel of a small canvas. Lost columns
           stay clear, so the page shows through them. */
        function rasterOf(shown) {
            raster.width = shown;
            raster.height = layout.rows;
            const small = raster.getContext('2d');
            const image = small.createImageData(shown, layout.rows);
            const data = new Uint32Array(image.data.buffer);
            for (let x = 0; x < shown; x += 1) {
                const column = columns[columns.length - shown + x];
                if (!column) continue;
                for (let y = 0; y < layout.rows; y += 1) data[y * shown + x] = pixels[column[y]];
            }
            small.putImageData(image, 0, 0);
            return raster;
        }

        /* The strip: the newest columns at the right, one to a CSS pixel as in the waterfall,
           and every frequency in the strip's height. */
        function drawStrip() {
            const width = Math.floor(stripCanvas.clientWidth);
            if (strip.hidden || width === 0) return;
            const ratio = window.devicePixelRatio || 1;
            const wide = Math.round(width * ratio);
            const high = Math.round(STRIP_HEIGHT * ratio);
            if (stripCanvas.width !== wide || stripCanvas.height !== high) {
                stripCanvas.width = wide;
                stripCanvas.height = high;
            }
            const context = stripCanvas.getContext('2d');
            context.setTransform(ratio, 0, 0, ratio, 0, 0);
            context.clearRect(0, 0, width, STRIP_HEIGHT);
            const shown = Math.min(width, columns.length);
            if (layout && shown > 0) {
                context.imageSmoothingEnabled = false;
                context.drawImage(rasterOf(shown), 0, 0, shown, layout.rows, width - shown, 0, shown, STRIP_HEIGHT);
            }
            /* The line at 0 Hz and the two edges' frequencies are drawn with or without sound,
               so the strip looks the same kind of thing when it is quiet. The top frequency
               is at the top and 0 kHz at the bottom, because frequency runs up the strip.
               They have the panel colour behind them, so a call that passes under them does
               not hide them. */
            const style = getComputedStyle(stripCanvas);
            context.fillStyle = style.getPropertyValue('--line').trim();
            context.globalAlpha = 0.6;
            context.fillRect(0, STRIP_HEIGHT - 1, width, 1);
            context.globalAlpha = 1;
            const labels = layout ? [[TEXT.stripEdge(layout.topHz), 6], [TEXT.stripEdge(0), STRIP_HEIGHT - 7]] : [[TEXT.stripWaiting, STRIP_HEIGHT / 2]];
            context.font = '10px ' + style.fontFamily;
            context.textAlign = 'left';
            context.textBaseline = 'middle';
            const labelWidth = Math.ceil(Math.max.apply(null, labels.map(function (label) { return context.measureText(label[0]).width; })));
            context.fillStyle = style.getPropertyValue('--panel').trim();
            context.globalAlpha = 0.85;
            context.fillRect(0, 0, labelWidth + 8, STRIP_HEIGHT - 1);
            context.globalAlpha = 1;
            context.fillStyle = style.getPropertyValue('--muted').trim();
            labels.forEach(function (label) { context.fillText(label[0], 4, label[1]); });
        }

        function plotWidth() {
            return Math.max(0, Math.floor(canvas.clientWidth) - GUTTER);
        }

        function yOf(hz) {
            /* Row 0 is the top frequency and the last row is 0 Hz; a row's centre is its frequency. */
            const rowHeight = PLOT_HEIGHT / layout.rows;
            return (1 - hz / layout.topHz) * (PLOT_HEIGHT - rowHeight) + rowHeight / 2;
        }

        function draw() {
            frame = null;
            if (!dirty || document.hidden || fall.hidden || canvas.clientWidth === 0) return;
            dirty = false;
            drawStrip();
            const ratio = window.devicePixelRatio || 1;
            const width = Math.floor(canvas.clientWidth);
            const wide = Math.round(width * ratio);
            const high = Math.round(PLOT_HEIGHT * ratio);
            /* The backing store is in device pixels, so the picture is sharp on any screen. */
            if (canvas.width !== wide || canvas.height !== high) {
                canvas.width = wide;
                canvas.height = high;
            }
            const context = canvas.getContext('2d');
            const style = getComputedStyle(canvas);
            const ink = style.getPropertyValue('--text').trim();
            const muted = style.getPropertyValue('--muted').trim();
            const line = style.getPropertyValue('--line').trim();
            const panel = style.getPropertyValue('--panel').trim();
            context.setTransform(ratio, 0, 0, ratio, 0, 0);
            context.clearRect(0, 0, width, PLOT_HEIGHT);
            const plot = plotWidth();
            const shown = Math.min(plot, columns.length);
            leftEdge.textContent = layout ? TEXT.ago(Math.round(plot * layout.columnMs / 1000)) : '';

            if (layout && shown > 0) {
                /* The small canvas is stretched with no smoothing. */
                context.imageSmoothingEnabled = false;
                context.drawImage(rasterOf(shown), 0, 0, shown, layout.rows, GUTTER + plot - shown, 0, shown, PLOT_HEIGHT);
            }

            /* The frequency axis: its line, and a label every 20 kHz (50 above 130 kHz). */
            context.strokeStyle = line;
            context.lineWidth = 1;
            context.beginPath();
            context.moveTo(GUTTER - 0.5, 0);
            context.lineTo(GUTTER - 0.5, PLOT_HEIGHT);
            context.stroke();
            context.fillStyle = muted;
            context.font = '11px ' + style.fontFamily;
            context.textAlign = 'right';
            context.textBaseline = 'middle';
            context.fillText(TEXT.unit, GUTTER - 5, 6);
            if (layout) {
                const step = layout.topHz <= 130000 ? 20000 : 50000;
                for (let hz = 0; hz <= layout.topHz; hz += step) {
                    const y = yOf(hz);
                    /* Not under the unit at the top, and not cut by the bottom edge. */
                    if (y < 20 || y > PLOT_HEIGHT - 6) continue;
                    context.fillText(String(hz / 1000), GUTTER - 5, y);
                    context.beginPath();
                    context.moveTo(GUTTER - 3, Math.round(y) + 0.5);
                    context.lineTo(GUTTER, Math.round(y) + 0.5);
                    context.stroke();
                }
                context.fillText('0', GUTTER - 5, PLOT_HEIGHT - 6);

                /* Each detection: a ring at its peak frequency, in the column that was the
                   newest when its packet arrived. The call itself is at the ring or just
                   left of it, because the X8 sends a detection after the call has ended. */
                marks.forEach(function (mark) {
                    const x = GUTTER + plot - (total - mark.column) + 0.5;
                    if (x < GUTTER + 6 || mark.hz > layout.topHz) return;
                    const y = yOf(mark.hz);
                    context.beginPath();
                    context.arc(x, y, 6, 0, Math.PI * 2);
                    context.lineWidth = 4;
                    context.strokeStyle = panel;
                    context.stroke();
                    context.lineWidth = 1.5;
                    context.strokeStyle = ink;
                    context.stroke();
                });
            }
        }

        function redraw() {
            dirty = true;
            if (frame === null && !document.hidden) frame = requestAnimationFrame(draw);
        }

        function addColumns(parsed) {
            const same = layout && layout.rows === parsed.rows && layout.columnMs === parsed.columnMs && layout.topHz === parsed.topHz;
            if (!same) {
                columns = [];
                marks = [];
                lastNumber = null;
                layout = { rows: parsed.rows, columnMs: parsed.columnMs, topHz: parsed.topHz };
            }
            if (parsed.columns.length === 0 || parsed.rows === 0) return;
            /* The packet names its last column. Columns between the last one seen and this
               packet's first were lost. A number that goes backwards is taken as no loss. */
            const firstNumber = (parsed.lastColumn - parsed.columns.length + 1) & 0xffff;
            const lost = lastNumber === null ? 0 : (firstNumber - lastNumber - 1) & 0xffff;
            if (lost > 0 && lost < 0x8000) {
                for (let i = 0; i < Math.min(lost, GAP_LIMIT); i += 1) columns.push(null);
                total += Math.min(lost, GAP_LIMIT);
            }
            parsed.columns.forEach(function (column) { columns.push(column); });
            total += parsed.columns.length;
            lastNumber = parsed.lastColumn;
            if (columns.length > KEEP_COLUMNS) columns.splice(0, columns.length - KEEP_COLUMNS);
            marks = marks.filter(function (mark) { return total - mark.column < KEEP_COLUMNS; });
            redraw();
        }

        /* The frequency and time under the pointer or finger. */
        function point(event) {
            if (!layout) return;
            const box = canvas.getBoundingClientRect();
            const x = event.clientX - box.left;
            const y = event.clientY - box.top;
            const plot = plotWidth();
            if (x < GUTTER || x > GUTTER + plot || y < 0 || y > PLOT_HEIGHT) {
                under.textContent = '';
                return;
            }
            const rowHeight = PLOT_HEIGHT / layout.rows;
            const row = Math.min(layout.rows - 1, Math.floor(y / rowHeight));
            const hz = layout.topHz * (layout.rows - 1 - row) / (layout.rows - 1);
            under.textContent = TEXT.under(hz, (GUTTER + plot - x) * layout.columnMs / 1000);
        }
        canvas.addEventListener('pointermove', point);
        canvas.addEventListener('pointerdown', point);
        canvas.addEventListener('pointerleave', function () { under.textContent = ''; });

        function useTheme() {
            const ramp = RAMPS[darkTheme() ? 'dark' : 'light'];
            pixels = palette(ramp);
            keyBar.style.background = 'linear-gradient(to right, ' + ramp.join(', ') + ')';
            redraw();
        }
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', useTheme);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) redraw(); });
        if (window.ResizeObserver) {
            new ResizeObserver(redraw).observe(canvas);
            new ResizeObserver(redraw).observe(stripCanvas);
        }

        /* Both */

        function show() {
            heard.hidden = !saved.detections;
            fall.hidden = !saved.waterfall;
            strip.hidden = !saved.waterfall || !refusal.hidden;
            /* With the waterfall off no columns arrive, so what was drawn would be stale
               when it is turned on again. */
            if (!saved.waterfall) {
                columns = [];
                marks = [];
                lastNumber = null;
            }
            if (saved.waterfall) redraw();
        }

        function packet(parsed) {
            if (parsed.type === 'bat-detection') {
                const detection = Object.assign({ at: Date.now() }, parsed);
                found.unshift(detection);
                found = found.slice(0, LIST_LENGTH + 1);
                if (isBat(detection)) batCount += 1;
                else otherCount += 1;
                /* A ring only while the waterfall is arriving, so that it has a column to sit at. */
                if (saved.waterfall && layout) marks.push({ column: total, hz: parsed.peakHz });
                showFound();
                redraw();
            } else if (parsed.type === 'waterfall') {
                addColumns(parsed);
            }
        }

        function reset() {
            found = [];
            batCount = 0;
            otherCount = 0;
            columns = [];
            marks = [];
            total = 0;
            lastNumber = null;
            layout = null;
            refusal.hidden = true;
            choices.hidden = false;
            showFound();
            show();
            redraw();
        }

        container.append(choices, refusal, heard, fall);
        useTheme();
        reset();
        return {
            packet: packet,
            reset: reset,
            /* The X8 does not know the request: its bat firmware is older. */
            refused: function () {
                refusal.hidden = false;
                choices.hidden = true;
                heard.hidden = true;
                fall.hidden = true;
                strip.hidden = true;
            },
            waterfall: fall,
            /* What to ask the X8 for. */
            wanted: function () { return { detections: saved.detections, waterfall: saved.waterfall }; }
        };
    }

    window.X8BluetoothBats = { setUp: setUp };
}());
