import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {getLoginManager} from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async', 'read_line_finish_utf8');

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DEBOUNCE_MS = 150;
const SNOOZE_MIN = 10;
const ALARM_SOUND = 'sounds/alarm.ogg';
const ALARM_REPEAT_S = 10;
const ALARM_MAX_S = 60;
const LEADS = [0, 5, 10, 15, 30];
const THEMES = [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']];

const pad = n => String(n).padStart(2, '0');
const isoDate = d => `${d.get_year()}-${pad(d.get_month())}-${pad(d.get_day_of_month())}`;
const hhmm = d => `${pad(d.get_hour())}:${pad(d.get_minute())}`;
const now = () => GLib.DateTime.new_now_local();
const unixNow = () => now().to_unix();
const unixAt = (date, time) =>
    GLib.DateTime.new_local(...date.split('-').map(Number), ...time.split(':').map(Number), 0).to_unix();

const REPEATS = [['', 'Never'], ['daily', 'Daily'], ['weekdays', 'Weekdays'],
    ['weekly', 'Weekly'], ['monthly', 'Monthly']];
const dayAt = iso => GLib.DateTime.new_local(...iso.split('-').map(Number), 12, 0, 0);

function fallsOn(series, date) {
    const [d, start] = [dayAt(date), dayAt(series.start)];
    switch (series.repeat) {
    case 'daily': return true;
    case 'weekdays': return d.get_day_of_week() <= 5;
    case 'weekly': return d.get_day_of_week() === start.get_day_of_week();
    case 'monthly': {
        const length = GLib.DateTime.new_local(d.get_year(), d.get_month(), 1, 12, 0, 0)
            .add_months(1).add_days(-1).get_day_of_month();
        return d.get_day_of_month() === Math.min(start.get_day_of_month(), length);
    }
    default: return false;
    }
}

function dueDate(series, today) {
    for (let d = dayAt(today), i = 0; i < 32; d = d.add_days(-1), i++) {
        const date = isoDate(d);
        if (date <= series.last)
            return null;
        if (fallsOn(series, date))
            return date;
    }
    return null;
}

function sortTasks(tasks) {
    return tasks.sort((a, b) => {
        if (!a.time !== !b.time)
            return a.time ? -1 : 1;
        return (a.time ?? '').localeCompare(b.time ?? '') ||
            (a.created_at ?? '').localeCompare(b.created_at ?? '');
    });
}

const RING_COLORS = [[25, '#ff453a'], [50, '#ff9f0a'], [75, '#64d2ff'], [100, '#0a84ff']];
const RING_DONE = '#30d158';
const RING_TRACK = 'rgba(255,255,255,0.16)';
const RING_TRACK_LIGHT = 'rgba(60,60,67,0.12)';

function ringColor(done, total) {
    if (!total)
        return 'rgba(255,255,255,0.45)';
    const pct = 100 * done / total;
    if (pct >= 100)
        return RING_DONE;
    return RING_COLORS.find(([limit]) => pct < limit)[1];
}

function parseColor(css) {
    const m = css.match(/^#(..)(..)(..)$/);
    if (m)
        return [...m.slice(1).map(h => parseInt(h, 16) / 255), 1];
    const [r, g, b, a] = css.match(/[\d.]+/g).map(Number);
    return [r / 255, g / 255, b / 255, a];
}

const ProgressRing = GObject.registerClass(
class ProgressRing extends St.DrawingArea {
    _init(styleClass) {
        super._init({style_class: styleClass, y_align: Clutter.ActorAlign.CENTER});
        this._done = 0;
        this._total = 0;
        this._track = RING_TRACK;
    }

    setTrack(color) {
        if (color !== this._track) {
            this._track = color;
            this.queue_repaint();
        }
    }

    setProgress(done, total) {
        if (done === this._done && total === this._total)
            return;
        this._done = done;
        this._total = total;
        this.queue_repaint();
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const lineWidth = Math.max(2, Math.round(Math.min(w, h) * 0.14));
        const r = (Math.min(w, h) - lineWidth) / 2;
        const [cx, cy] = [w / 2, h / 2];
        cr.setLineWidth(lineWidth);
        cr.setLineCap(Cairo.LineCap.ROUND);

        cr.setSourceRGBA(...parseColor(this._track));
        cr.arc(cx, cy, r, 0, 2 * Math.PI);
        cr.stroke();

        if (this._total && this._done) {
            const start = -Math.PI / 2;
            cr.setSourceRGBA(...parseColor(ringColor(this._done, this._total)));
            cr.arc(cx, cy, r, start, start + 2 * Math.PI * this._done / this._total);
            cr.stroke();
        }
        cr.$dispose();
    }
});

class Alarm {
    constructor(path) {
        this._path = path;
        this._timerId = 0;
        this._cancel = null;
        this.owner = null;
    }

    get ringing() {
        return this._timerId !== 0;
    }

    start(owner) {
        this.stop();
        this.owner = owner;
        this._cancel = new Gio.Cancellable();
        const file = Gio.File.new_for_path(this._path);
        const play = () => global.display.get_sound_player()
            .play_from_file(file, 'Task alarm', this._cancel);
        let left = Math.floor(ALARM_MAX_S / ALARM_REPEAT_S);
        play();
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, ALARM_REPEAT_S, () => {
            if (--left <= 0) {
                this._timerId = 0;
                return GLib.SOURCE_REMOVE;
            }
            play();
            return GLib.SOURCE_CONTINUE;
        });
    }

    stop() {
        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = 0;
        this._cancel?.cancel();
        this._cancel = null;
        this.owner = null;
    }
}

class Store {
    constructor() {
        const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'fedora-tasks']);
        GLib.mkdir_with_parents(dir, 0o755);
        this.dir = Gio.File.new_for_path(dir);
        this.file = this.dir.get_child('tasks.json');
        this.settingsFile = this.dir.get_child('settings.json');
        this.tasks = [];
        this.series = [];
        this.lockPath = this.dir.get_child('tasks.json.lock').get_path();
        this._unreadable = false;
        this._queue = Promise.resolve();
    }

    loadSettings() {
        try {
            const [, bytes] = this.settingsFile.load_contents(null);
            return JSON.parse(new TextDecoder().decode(bytes)) ?? {};
        } catch {
            return {};
        }
    }

    saveSettings(settings) {
        try {
            this.settingsFile.replace_contents(new TextEncoder().encode(`${JSON.stringify(settings)}\n`),
                null, false, Gio.FileCreateFlags.NONE, null);
        } catch (e) {
            console.error(`todo-fedora: cannot write settings: ${e.message}`);
        }
    }

    load() {
        this._unreadable = false;
        try {
            const [, bytes] = this.file.load_contents(null);
            const data = JSON.parse(new TextDecoder().decode(bytes));
            this.tasks = Array.isArray(data?.tasks) ? data.tasks : [];
            this.series = Array.isArray(data?.series) ? data.series : [];
        } catch (e) {
            this._unreadable = !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND);
            if (this._unreadable)
                console.warn(`todo-fedora: cannot read ${this.file.get_path()}: ${e.message}`);
            this.tasks = [];
            this.series = [];
        }
    }

    modify(fn) {
        this._queue = this._queue.then(() => this._modifyLocked(fn)).catch(e => {
            console.error(`todo-fedora: cannot save: ${e.message}`);
            Main.notifyError('Todo Fedora could not save', e.message);
        });
    }

    async _modifyLocked(fn) {
        const holder = Gio.Subprocess.new(['flock', '-w', '5', this.lockPath, 'sh', '-c', 'echo; read _'],
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        const output = new Gio.DataInputStream({base_stream: holder.get_stdout_pipe()});
        try {
            const [line] = await output.read_line_async(GLib.PRIORITY_DEFAULT, null);
            if (line === null)
                throw new Error('the task file is locked by another program');

            this.load();
            if (this._unreadable)
                throw new Error(`${this.file.get_path()} is not readable, so it was left unchanged`);
            fn(this.tasks, this.series);
            const data = {version: 1, tasks: this.tasks, series: this.series};
            this.file.replace_contents(new TextEncoder().encode(`${JSON.stringify(data, null, 1)}\n`),
                null, false, Gio.FileCreateFlags.NONE, null);
        } finally {
            holder.get_stdin_pipe().close(null);
        }
    }

    newDay(today) {
        const late = t => !t.done && t.date < today &&
            (!t.series || this.series.some(s => s.id === t.series && s.last === t.series_date));
        this.load();
        if (!this.series.some(s => dueDate(s, today)) && !this.tasks.some(late))
            return;
        this.modify((tasks, series) => {
            for (const s of series) {
                const date = dueDate(s, today);
                if (!date)
                    continue;
                s.last = date;
                tasks.push({
                    id: GLib.uuid_string_random(), title: s.title, date, time: s.time,
                    done: false, done_at: null, notes: s.notes,
                    created_at: now().format_iso8601(), series: s.id, series_date: date,
                });
            }
            tasks.filter(late).forEach(t => {
                t.carried_from ??= t.date;
                t.date = today;
            });
        });
    }

    repeatOf(task) {
        return this.series.find(s => s.id === task.series)?.repeat ?? '';
    }

    forDate(date) {
        return sortTasks(this.tasks.filter(t => t.date === date));
    }
}

const TasksIndicator = GObject.registerClass(
class TasksIndicator extends PanelMenu.Button {
    _init(reminders, soundPath) {
        super._init(0.5, 'Todo Fedora');
        this._store = new Store();
        this._viewDate = isoDate(now());
        this._rem = reminders;
        this._source = null;
        this._debounceId = 0;
        this._reminderId = 0;
        this._midnightId = 0;
        this._edit = null;
        const theme = this._store.loadSettings().theme;
        this._theme = THEMES.some(([id]) => id === theme) ? theme : 'auto';

        const lead = this._store.loadSettings().lead;
        this._lead = LEADS.includes(lead) ? lead : 0;
        this._alarmOn = this._store.loadSettings().alarm !== false;
        this._alarm = new Alarm(soundPath);

        this._buildPanel();
        this._buildMenu();

        this._iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._ifaceId = this._iface.connect('changed::color-scheme', () => this._applyTheme());
        this._applyTheme();

        this._monitor = this._store.dir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._monitorId = this._monitor.connect('changed', (_m, file, other) => {
            const names = [file?.get_basename(), other?.get_basename()];
            if (names.includes('tasks.json'))
                this._queueReload();
        });

        this._menuOpenId = this.menu.connect('open-state-changed', (_menu, open) => {
            if (open) {
                this._viewDate = isoDate(now());
                this._refresh();
            } else {
                this._edit = null;
                this._modeList.hide();
            }
        });

        this._loginManager = getLoginManager();
        this._sleepId = this._loginManager.connect('prepare-for-sleep', (_lm, aboutToSuspend) => {
            if (!aboutToSuspend)
                this._onResume();
        });

        this._store.newDay(isoDate(now()));
        this._store.load();
        this._refresh();
        this._scheduleMidnight();
    }

    openForTyping() {
        this.menu.open();
        this._titleEntry.grab_key_focus();
    }

    _onResume() {
        this._clearTimer('_midnightId');
        this._viewDate = isoDate(now());
        this._store.newDay(this._viewDate);
        this._refresh();
        this._scheduleMidnight();
    }

    _clearTimer(name) {
        if (this[name])
            GLib.source_remove(this[name]);
        this[name] = 0;
    }

    _buildPanel() {
        const box = new St.BoxLayout({style_class: 'ft-panel'});
        this._panelRing = new ProgressRing('ft-panel-ring');
        this._panelLabel = new St.Label({
            style_class: 'ft-panel-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(this._panelRing);
        box.add_child(this._panelLabel);
        this.add_child(box);
    }

    _buildMenu() {
        this.menu.actor.add_style_class_name('ft-popup');
        const item = new PopupMenu.PopupBaseMenuItem({
            reactive: false, can_focus: false, style_class: 'ft-menu-item',
        });
        const main = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL, style_class: 'ft-main', x_expand: true,
        });
        item.add_child(main);
        this.menu.addMenuItem(item);

        const header = new St.BoxLayout({style_class: 'ft-header'});
        const titles = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL, x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._dayLabel = new St.Label({style_class: 'ft-day'});
        this._dateLabel = new St.Label({style_class: 'ft-date'});
        titles.add_child(this._dayLabel);
        titles.add_child(this._dateLabel);

        const nav = new St.BoxLayout({style_class: 'ft-nav-group', y_align: Clutter.ActorAlign.CENTER});
        for (const [icon, name, delta] of [['pan-start-symbolic', 'Previous day', -1],
            ['pan-end-symbolic', 'Next day', 1]]) {
            const btn = new St.Button({
                style_class: 'ft-nav', accessible_name: name, can_focus: true,
                child: new St.Icon({icon_name: icon, style_class: 'ft-nav-icon'}),
            });
            btn.connect('clicked', () => this._shiftDay(delta));
            nav.add_child(btn);
        }

        const ringBox = new St.Widget({
            layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER,
        });
        this._bigRing = new ProgressRing('ft-big-ring');
        this._pctLabel = new St.Label({
            style_class: 'ft-ring-pct',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
        });
        ringBox.add_child(this._bigRing);
        ringBox.add_child(this._pctLabel);

        header.add_child(titles);
        header.add_child(nav);
        header.add_child(ringBox);
        main.add_child(header);

        this._list = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL, style_class: 'ft-card', x_expand: true,
        });
        this._scroll = new St.ScrollView({
            style_class: 'ft-scroll vfade', overlay_scrollbars: false,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC, child: this._list,
        });
        main.add_child(this._scroll);

        const add = new St.BoxLayout({style_class: 'ft-add'});
        const addBtn = new St.Button({
            style_class: 'ft-add-btn', accessible_name: 'Add task', can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: 'list-add-symbolic', style_class: 'ft-add-icon'}),
        });
        this._titleEntry = new St.Entry({
            style_class: 'ft-entry', hint_text: 'New task', can_focus: true, x_expand: true,
        });
        this._timeEntry = new St.Entry({
            style_class: 'ft-entry ft-time-entry', hint_text: 'HH:MM', can_focus: true,
        });
        this._timeEntry.clutter_text.max_length = 5;
        this._titleEntry.clutter_text.connect('activate', () => this._addFromEntry());
        this._timeEntry.clutter_text.connect('activate', () => this._addFromEntry());
        this._timeEntry.clutter_text.connect('text-changed',
            () => this._timeEntry.remove_style_class_name('ft-invalid'));
        addBtn.connect('clicked', () => this._addFromEntry());
        add.add_child(addBtn);
        add.add_child(this._titleEntry);
        add.add_child(this._timeEntry);
        main.add_child(add);

        const early = new St.BoxLayout({style_class: 'ft-footer'});
        early.add_child(new St.Label({
            style_class: 'ft-footer-label', text: 'Early reminder',
            x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        }));
        this._leadLabel = new St.Label();
        const leadBtn = new St.Button({
            style_class: 'ft-mode-btn', can_focus: true, accessible_name: 'Early reminder',
            child: this._leadLabel,
        });
        leadBtn.connect('clicked', () => this._cycleLead());
        early.add_child(leadBtn);
        main.add_child(early);
        this._showLead();

        const alarm = new St.BoxLayout({style_class: 'ft-footer'});
        alarm.add_child(new St.Label({
            style_class: 'ft-footer-label', text: 'Alarm sound',
            x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        }));
        this._alarmLabel = new St.Label({text: this._alarmOn ? 'On' : 'Off'});
        const alarmBtn = new St.Button({
            style_class: 'ft-mode-btn', can_focus: true, accessible_name: 'Alarm sound',
            child: this._alarmLabel,
        });
        alarmBtn.connect('clicked', () => this._toggleAlarm());
        alarm.add_child(alarmBtn);
        main.add_child(alarm);

        const footer = new St.BoxLayout({style_class: 'ft-footer'});
        footer.add_child(new St.Label({
            style_class: 'ft-footer-label', text: 'Appearance',
            x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        }));
        this._modeLabel = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        const modeBox = new St.BoxLayout({style_class: 'ft-mode-box'});
        modeBox.add_child(this._modeLabel);
        modeBox.add_child(new St.Icon({icon_name: 'pan-down-symbolic', style_class: 'ft-mode-arrow'}));
        const modeBtn = new St.Button({
            style_class: 'ft-mode-btn', can_focus: true, accessible_name: 'Appearance',
            child: modeBox,
        });
        modeBtn.connect('clicked', () => this._modeList.visible = !this._modeList.visible);
        footer.add_child(modeBtn);
        main.add_child(footer);

        this._modeList = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL, style_class: 'ft-mode-list', visible: false,
        });
        this._modeChecks = {};
        for (const [id, name] of THEMES) {
            const opt = new St.BoxLayout({
                style_class: 'ft-mode-opt-box', x_expand: true, x_align: Clutter.ActorAlign.FILL,
            });
            this._modeChecks[id] = new St.Icon({icon_name: 'object-select-symbolic', style_class: 'ft-mode-check'});
            opt.add_child(this._modeChecks[id]);
            opt.add_child(new St.Label({text: name, x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
            const btn = new St.Button({
                style_class: 'ft-mode-opt', can_focus: true, accessible_name: name,
                x_expand: true, x_align: Clutter.ActorAlign.FILL, child: opt,
            });
            btn.connect('clicked', () => this._setTheme(id));
            this._modeList.add_child(btn);
        }
        main.add_child(this._modeList);
    }

    _showLead() {
        this._leadLabel.text = this._lead ? `${this._lead} min` : 'Off';
    }

    _cycleLead() {
        this._lead = LEADS[(LEADS.indexOf(this._lead) + 1) % LEADS.length];
        this._store.saveSettings({...this._store.loadSettings(), lead: this._lead});
        this._showLead();
        this._scheduleReminder();
    }

    _toggleAlarm() {
        this._alarmOn = !this._alarmOn;
        this._store.saveSettings({...this._store.loadSettings(), alarm: this._alarmOn});
        this._alarmLabel.text = this._alarmOn ? 'On' : 'Off';
        if (!this._alarmOn)
            this._alarm.stop();
    }

    _setTheme(id) {
        this._theme = id;
        this._modeList.hide();
        this._store.saveSettings({...this._store.loadSettings(), theme: id});
        this._applyTheme();
    }

    _applyTheme() {
        const light = this._theme === 'light' ||
            (this._theme === 'auto' && this._iface.get_string('color-scheme') !== 'prefer-dark');
        if (light)
            this.menu.actor.add_style_class_name('ft-light');
        else
            this.menu.actor.remove_style_class_name('ft-light');
        this._bigRing.setTrack(light ? RING_TRACK_LIGHT : RING_TRACK);
        this._modeLabel.text = THEMES.find(([id]) => id === this._theme)[1];
        for (const [id, icon] of Object.entries(this._modeChecks))
            icon.opacity = id === this._theme ? 255 : 0;
    }

    _taskRow(task, overdue, first) {
        const row = new St.BoxLayout({style_class: 'ft-row'});
        if (first)
            row.add_style_class_name('ft-first');
        if (task.done)
            row.add_style_class_name('ft-done');
        else if (overdue)
            row.add_style_class_name('ft-overdue');

        const check = new St.Button({
            style_class: 'ft-check', can_focus: true, toggle_mode: true,
            checked: !!task.done, y_align: Clutter.ActorAlign.START,
            accessible_name: task.done ? 'Mark not done' : 'Mark done',
            child: new St.Icon({icon_name: 'object-select-symbolic', style_class: 'ft-check-icon'}),
        });
        check.connect('clicked', () => this._modifyTask(task.id, t => {
            t.done = !t.done;
            t.done_at = t.done ? now().format_iso8601() : null;
        }));

        const text = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL, style_class: 'ft-text', x_expand: true,
        });
        const title = new St.Label({style_class: 'ft-title', x_expand: true});
        title.clutter_text.set({
            line_wrap: true,
            line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE,
        });
        const escape = s => GLib.markup_escape_text(s ?? '', -1);
        title.clutter_text.set_markup(task.done ? `<s>${escape(task.title)}</s>` : escape(task.title));
        text.add_child(title);

        const from = task.carried_from && !task.done
            ? `from ${GLib.DateTime.new_local(...task.carried_from.split('-').map(Number), 12, 0, 0)
                .format('%e %b').trim()}` : null;
        const repeat = this._store.repeatOf(task);
        const meta = [task.time, repeat && `↻ ${REPEATS.find(([id]) => id === repeat)?.[1]}`,
            from, task.notes].filter(Boolean).join('  ·  ');
        if (meta) {
            const sub = new St.Label({style_class: 'ft-meta', text: meta, x_expand: true});
            sub.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
            text.add_child(sub);
        }

        const edit = new St.Button({
            style_class: 'ft-edit', can_focus: true, accessible_name: 'Edit task',
            y_align: Clutter.ActorAlign.START,
            child: new St.Icon({icon_name: 'document-edit-symbolic', style_class: 'ft-edit-icon'}),
        });
        edit.connect('clicked', () => this._editTask(task));

        const del = new St.Button({
            style_class: 'ft-del', can_focus: true, accessible_name: 'Delete task',
            y_align: Clutter.ActorAlign.START,
            child: new St.Icon({icon_name: 'edit-delete-symbolic', style_class: 'ft-del-icon'}),
        });
        del.connect('clicked', () => this._store.modify(tasks => {
            const i = tasks.findIndex(t => t.id === task.id);
            if (i >= 0)
                tasks.splice(i, 1);
        }));

        row.add_child(check);
        row.add_child(text);
        row.add_child(edit);
        row.add_child(del);
        return row;
    }

    _editTask(task) {
        this._edit = {
            id: task.id, title: task.title, time: task.time ?? '', notes: task.notes ?? '',
            date: task.date, repeat: this._store.repeatOf(task),
        };
        this._refresh();
    }

    _showRepeat() {
        this._repeatLabel.text = `↻ ${REPEATS.find(([id]) => id === this._edit.repeat)?.[1]}`;
    }

    _cycleRepeat() {
        const i = REPEATS.findIndex(([id]) => id === this._edit.repeat);
        this._edit.repeat = REPEATS[(i + 1) % REPEATS.length][0];
        this._showRepeat();
    }

    _editRow(first) {
        const draft = this._edit;
        const row = new St.BoxLayout({style_class: 'ft-row ft-editing'});
        if (first)
            row.add_style_class_name('ft-first');

        const fields = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL, style_class: 'ft-edit-fields', x_expand: true,
        });
        const entry = (key, hint, cls) => {
            const e = new St.Entry({
                style_class: `ft-entry ft-edit-entry ${cls}`, hint_text: hint,
                can_focus: true, text: draft[key],
            });
            e.clutter_text.connect('text-changed', () => {
                draft[key] = e.text;
                e.remove_style_class_name('ft-invalid');
            });
            e.clutter_text.connect('activate', () => this._saveEdit());
            e.clutter_text.connect('key-press-event', (_a, event) => {
                if (event.get_key_symbol() !== Clutter.KEY_Escape)
                    return Clutter.EVENT_PROPAGATE;
                this._edit = null;
                this._refresh();
                return Clutter.EVENT_STOP;
            });
            return e;
        };
        const btn = (cls, icon, name, fn) => {
            const b = new St.Button({
                style_class: cls, can_focus: true, accessible_name: name,
                y_align: Clutter.ActorAlign.START,
                child: new St.Icon({icon_name: icon, style_class: 'ft-edit-icon'}),
            });
            b.connect('clicked', fn);
            return b;
        };
        const title = entry('title', 'Title', 'ft-edit-title');
        this._editTime = entry('time', 'HH:MM', 'ft-time-entry');
        this._editTime.clutter_text.max_length = 5;
        const notes = entry('notes', 'Notes', 'ft-edit-notes');
        notes.x_expand = true;
        const second = new St.BoxLayout({style_class: 'ft-edit-line'});
        second.add_child(this._editTime);
        second.add_child(notes);
        fields.add_child(title);
        fields.add_child(second);

        const dateLine = new St.BoxLayout({style_class: 'ft-edit-line'});
        this._editDate = new St.Label({
            style_class: 'ft-edit-date', y_align: Clutter.ActorAlign.CENTER,
        });
        const step = (icon, name, delta) => btn('ft-nav', icon, name, () => this._stepEditDate(delta));
        dateLine.add_child(step('pan-start-symbolic', 'Earlier date', -1));
        dateLine.add_child(this._editDate);
        dateLine.add_child(step('pan-end-symbolic', 'Later date', 1));
        this._repeatLabel = new St.Label();
        const repeatBtn = new St.Button({
            style_class: 'ft-mode-btn', can_focus: true, accessible_name: 'Repeat',
            child: this._repeatLabel,
        });
        repeatBtn.connect('clicked', () => this._cycleRepeat());
        dateLine.add_child(repeatBtn);
        fields.add_child(dateLine);

        row.add_child(fields);
        row.add_child(btn('ft-save', 'object-select-symbolic', 'Save', () => this._saveEdit()));
        row.add_child(btn('ft-cancel', 'window-close-symbolic', 'Cancel', () => {
            this._edit = null;
            this._refresh();
        }));
        this._editTitle = title;
        this._showEditDate();
        this._showRepeat();
        return row;
    }

    _showEditDate() {
        this._editDate.text = GLib.DateTime.new_local(...this._edit.date.split('-').map(Number), 12, 0, 0)
            .format('%a %e %b').replace(/\s+/g, ' ');
    }

    _stepEditDate(delta) {
        const d = GLib.DateTime.new_local(...this._edit.date.split('-').map(Number), 12, 0, 0);
        this._edit.date = isoDate(d.add_days(delta));
        this._showEditDate();
    }

    _saveEdit() {
        const {id, title, time, notes, date, repeat} = this._edit;
        if (time.trim() && !TIME_RE.test(time.trim())) {
            this._editTime.add_style_class_name('ft-invalid');
            return;
        }
        if (!title.trim())
            return;
        this._store.modify((tasks, series) => {
            const t = tasks.find(x => x.id === id);
            if (!t)
                return;
            if (t.date !== date || (t.time ?? '') !== time.trim())
                delete t.snooze_until;
            t.title = title.trim();
            t.time = time.trim() || null;
            t.notes = notes.trim() || null;
            t.date = date;

            const i = series.findIndex(s => s.id === t.series);
            if (!repeat) {
                if (i >= 0)
                    series.splice(i, 1);
                delete t.series;
                delete t.series_date;
                return;
            }
            let s = series[i];
            if (!s) {
                s = {id: GLib.uuid_string_random(), start: date, last: date};
                series.push(s);
                t.series = s.id;
                t.series_date = date;
            } else if (s.repeat !== repeat) {
                s.start = date;
            }
            Object.assign(s, {title: t.title, time: t.time, notes: t.notes, repeat});
        });
        this._edit = null;
        this._refresh();
    }

    _refresh() {
        const n = now();
        const today = isoDate(n);
        const nowHm = hhmm(n);

        const todays = this._store.forDate(today);
        const done = todays.filter(t => t.done).length;
        const total = todays.length;
        this._setState(this, total === 0 ? 'empty' : done === total ? 'complete' : 'progress');
        this._panelLabel.text = total ? `${done}/${total}` : '';
        this._panelRing.setProgress(done, total);

        this._scheduleReminder();

        if (!this.menu.isOpen)
            return;
        const tasks = this._viewDate === today ? todays : this._store.forDate(this._viewDate);
        const vDone = tasks.filter(t => t.done).length;
        const vd = GLib.DateTime.new_local(...this._viewDate.split('-').map(Number), 0, 0, 0);
        const rel = {[-1]: 'Yesterday', 0: 'Today', 1: 'Tomorrow'}[this._dayOffset(today)];
        this._dayLabel.text = rel ?? vd.format('%A');
        const date = vd.format(rel ? '%A %e %B' : '%e %B').replace(/\s+/g, ' ').trim();
        this._dateLabel.text = tasks.length
            ? `${date}  ·  ${vDone} of ${tasks.length} done` : `${date}  ·  Nothing planned`;
        this._bigRing.setProgress(vDone, tasks.length);
        this._pctLabel.text = tasks.length ? `${Math.round(100 * vDone / tasks.length)}%` : '–';
        this._pctLabel.set_style(tasks.length ? `color: ${ringColor(vDone, tasks.length)};` : null);

        this._list.destroy_all_children();
        if (!tasks.length) {
            this._list.add_child(new St.Label({
                style_class: 'ft-empty-label', text: 'No tasks. Add one below.',
                x_align: Clutter.ActorAlign.CENTER,
            }));
        }
        this._editTime = this._editTitle = this._editDate = this._repeatLabel = null;
        if (this._edit && !tasks.some(t => t.id === this._edit.id))
            this._edit = null;
        tasks.forEach((t, i) => {
            if (t.id === this._edit?.id) {
                this._list.add_child(this._editRow(i === 0));
                return;
            }
            const overdue = !t.done && (this._viewDate < today ||
                (this._viewDate === today && t.time && t.time < nowHm));
            this._list.add_child(this._taskRow(t, overdue, i === 0));
        });
        this._editTitle?.clutter_text.grab_key_focus();
    }

    _setState(actor, state) {
        for (const s of ['empty', 'progress', 'complete'])
            actor.remove_style_class_name(`ft-${s}`);
        if (state)
            actor.add_style_class_name(`ft-${state}`);
    }

    _dayOffset(today) {
        const [a, b] = [today, this._viewDate].map(s => GLib.DateTime.new_utc(
            ...s.split('-').map(Number), 0, 0, 0));
        return Math.round(b.difference(a) / GLib.TIME_SPAN_DAY);
    }

    _shiftDay(delta) {
        const d = GLib.DateTime.new_local(...this._viewDate.split('-').map(Number), 12, 0, 0);
        this._viewDate = isoDate(d.add_days(delta));
        this._refresh();
    }

    _queueReload() {
        if (this._debounceId)
            return;
        this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DEBOUNCE_MS, () => {
            this._debounceId = 0;
            this._store.load();
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _modifyTask(id, fn) {
        this._store.modify(tasks => {
            const t = tasks.find(x => x.id === id);
            if (t)
                fn(t);
        });
    }

    _addFromEntry() {
        const title = this._titleEntry.text.trim();
        const time = this._timeEntry.text.trim();
        if (time && !TIME_RE.test(time)) {
            this._timeEntry.add_style_class_name('ft-invalid');
            return;
        }
        if (!title)
            return;
        this._store.modify(tasks => tasks.push({
            id: GLib.uuid_string_random(),
            title,
            date: this._viewDate,
            time: time || null,
            done: false,
            done_at: null,
            notes: null,
            created_at: now().format_iso8601(),
        }));
        this._titleEntry.text = '';
        this._timeEntry.text = '';
    }

    _fireTimes(task, today) {
        const times = [];
        if (task.date === today && task.time) {
            const due = unixAt(task.date, task.time);
            if (this._lead)
                times.push(due - this._lead * 60);
            times.push(due);
        }
        const snooze = task.snooze_until;
        return snooze ? [...times.filter(t => t > snooze), snooze] : times;
    }

    _scheduleReminder() {
        this._clearTimer('_reminderId');
        const today = isoDate(now());
        const {from, fired} = this._rem;
        const time = unixNow();
        let next = Infinity;

        for (const task of this._store.tasks.filter(t => !t.done)) {
            let due = false;
            for (const at of this._fireTimes(task, today)) {
                if (at > time) {
                    next = Math.min(next, at);
                } else if (at >= from && !fired.has(`${task.id}@${at}`)) {
                    fired.add(`${task.id}@${at}`);
                    due = true;
                }
            }
            if (due)
                this._notify(task);
        }

        if (next === Infinity)
            return;
        this._reminderId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, Math.max(1, next - time), () => {
            this._reminderId = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _scheduleMidnight() {
        const n = now();
        const midnight = GLib.DateTime.new_local(n.get_year(), n.get_month(),
            n.get_day_of_month(), 0, 0, 0).add_days(1);
        const secs = Math.ceil(midnight.difference(n) / GLib.TIME_SPAN_SECOND) + 1;
        this._midnightId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, secs, () => {
            this._midnightId = 0;
            this._viewDate = isoDate(now());
            this._store.newDay(this._viewDate);
            this._refresh();
            this._scheduleMidnight();
            return GLib.SOURCE_REMOVE;
        });
    }

    _dueText(task) {
        const mins = task.time ? Math.round((unixAt(task.date, task.time) - unixNow()) / 60) : 0;
        return mins > 0 ? `Due in ${mins} min · ${task.time}` : `Due now · ${task.time}`;
    }

    _notify(task) {
        if (!this._source) {
            this._source = new MessageTray.Source({
                title: 'Todo Fedora', iconName: 'checkbox-checked-symbolic',
            });
            this._source.connect('destroy', () => {
                this._source = null;
            });
            Main.messageTray.add(this._source);
        }
        const notification = new MessageTray.Notification({
            source: this._source,
            title: task.title,
            body: [this._dueText(task), task.notes].filter(Boolean).join(' · '),
            urgency: MessageTray.Urgency.HIGH,
        });
        const store = this._store;
        const change = fn => store.modify(tasks => {
            const t = tasks.find(x => x.id === task.id);
            if (t)
                fn(t);
        });
        notification.addAction('Done', () => change(t => {
            t.done = true;
            t.done_at = now().format_iso8601();
        }));
        notification.addAction(`Snooze ${SNOOZE_MIN} min`, () => change(t => {
            t.snooze_until = unixNow() + SNOOZE_MIN * 60;
        }));
        if (this._alarmOn && unixAt(task.date, task.time ?? '00:00') <= unixNow() + 1) {
            notification.urgency = MessageTray.Urgency.CRITICAL;
            const alarm = this._alarm;
            notification.connect('destroy', () => {
                if (alarm.owner === notification)
                    alarm.stop();
            });
            alarm.start(notification);
        }
        this._source.addNotification(notification);
    }

    destroy() {
        for (const id of ['_debounceId', '_reminderId', '_midnightId'])
            this._clearTimer(id);
        this._loginManager.disconnect(this._sleepId);
        this.menu.disconnect(this._menuOpenId);
        this._iface.disconnect(this._ifaceId);
        this._iface = null;
        this._loginManager = null;
        if (this._monitor) {
            this._monitor.disconnect(this._monitorId);
            this._monitor.cancel();
            this._monitor = null;
        }
        this._alarm.stop();
        this._source?.destroy();
        this._source = null;
        super.destroy();

        for (const key of Object.keys(this)) {
            if (key.startsWith('_'))
                this[key] = null;
        }
    }
});

export default class TodoFedoraExtension extends Extension {
    enable() {
        this._reminders ??= {from: unixNow() - now().get_second(), fired: new Set()};
        this._indicator = new TasksIndicator(this._reminders, `${this.path}/${ALARM_SOUND}`);
        Main.panel.addToStatusArea(this.uuid, this._indicator, 1, 'left');
        Main.wm.addKeybinding('open-shortcut', this.getSettings(), Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this._indicator.openForTyping());
    }

    disable() {
        Main.wm.removeKeybinding('open-shortcut');
        this._indicator?.destroy();
        this._indicator = null;
    }
}
