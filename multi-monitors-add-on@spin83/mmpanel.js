/*
Copyright (C) 2014  spin83

This program is free software; you can redistribute it and/or
modify it under the terms of the GNU General Public License
as published by the Free Software Foundation; either version 2
of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program; if not, visit https://www.gnu.org/licenses/.
*/
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Panel from 'resource:///org/gnome/shell/ui/panel.js';
import {EventEmitter} from 'resource:///org/gnome/shell/misc/signals.js';

function getMainIndicators() {
	let ret = {}
	Object.entries(Main.panel.statusArea)
		.forEach(([key, value]) => {
			if (true || (key.startsWith("appindicator-") && ["IndicatorStatusTrayIcon", "IndicatorStatusIcon"].includes(value.constructor.name))) {
				ret[key] = value;
			}
		})
	return ret;
}

// A secondary panel is a full Panel, so super._init() builds another date
// menu and quick settings. Those widgets connect to objects that outlive the
// panel (message tray, session mode, GSettings, clocks) and never disconnect.
// After the panel is destroyed the handlers keep running: the date menu's
// indicator hits `this._settings is null`, and disposed clock/event labels
// keep being updated. That work happens on the shell's main loop, so the
// focused application stops receiving input.
//
// Record those connections while the duplicate panel is built, and whenever
// one of those handlers connects something later, then disconnect them before
// the panel actor is destroyed.

let captureSink = null
let patchDepth = 0
let patchedMethods = []
let sessionStack = []
let sessionConnectOrig = null

function shouldTrack(target) {
	if (!target || target === Main.panel)
		return false
	// MessageTray is an actor, but its handlers are the ones that outlive us.
	if (target === Main.messageTray)
		return true
	return !(target instanceof Clutter.Actor)
}

function remember(sink, target, id) {
	if (!sink || !shouldTrack(target))
		return
	try {
		sink.push({target, id})
	} catch (e) {
		// Bookkeeping must not break the connect() that just succeeded.
	}
}

function wrapHandler(handler, sink) {
	if (typeof handler !== 'function' || handler._mmTracksPanel)
		return handler
	const wrapped = function (...args) {
		return runCaptured(sink, () => handler.apply(this, args))
	}
	wrapped._mmTracksPanel = true
	return wrapped
}

function patchedConnect(orig) {
	return function (...args) {
		if (captureSink && shouldTrack(this))
			args[1] = wrapHandler(args[1], captureSink)
		const id = orig.apply(this, args)
		if (captureSink)
			remember(captureSink, this, id)
		return id
	}
}

function patchConnect(proto, name) {
	const orig = proto[name]
	if (typeof orig !== 'function')
		return
	try {
		proto[name] = patchedConnect(orig)
		patchedMethods.push({proto, name, orig})
	} catch (e) {
		// Read-only on this GJS build; those connections stay untracked.
	}
}

function installPatches() {
	patchedMethods = []
	patchConnect(GObject.Object.prototype, 'connect')
	patchConnect(GObject.Object.prototype, 'connect_after')
	patchConnect(EventEmitter.prototype, 'connect')
}

function removePatches() {
	for (const {proto, name, orig} of patchedMethods) {
		try {
			proto[name] = orig
		} catch (e) {
		}
	}
	patchedMethods = []
}

function runCaptured(sink, buildFn) {
	const previous = captureSink
	captureSink = sink
	patchDepth++
	if (patchDepth === 1)
		installPatches()
	try {
		return buildFn()
	} finally {
		captureSink = previous
		patchDepth--
		if (patchDepth === 0)
			removePatches()
	}
}

// Quick-settings indicators connect to sessionMode after an await, so they
// miss the synchronous capture around super._init(). Patch that one object
// until the panel's construction has settled.
function beginSessionCapture(sink) {
	sessionStack.push(sink)
	if (sessionStack.length > 1)
		return
	sessionConnectOrig = Main.sessionMode.connect
	Main.sessionMode.connect = function (...args) {
		const sink = captureSink || sessionStack[sessionStack.length - 1]
		if (sink)
			args[1] = wrapHandler(args[1], sink)
		const id = sessionConnectOrig.apply(this, args)
		remember(sink, this, id)
		return id
	}
}

function endSessionCapture(sink) {
	const index = sessionStack.lastIndexOf(sink)
	if (index >= 0)
		sessionStack.splice(index, 1)
	if (sessionStack.length > 0)
		return
	delete Main.sessionMode.connect
	sessionConnectOrig = null
}

function hasDestroySignal(target) {
	try {
		return target instanceof GObject.Object &&
			GObject.signal_lookup('destroy', target.constructor.$gtype) !== 0
	} catch (e) {
		return false
	}
}

function watchTracked(entry) {
	if (!hasDestroySignal(entry.target))
		return
	try {
		entry.watchId = entry.target.connect('destroy', () => {
			entry.dead = true
		})
	} catch (e) {
	}
}

function disconnectTracked(entry) {
	if (entry.dead)
		return
	const {target, id, watchId} = entry
	try {
		if (watchId)
			target.disconnect(watchId)
	} catch (e) {
	}
	try {
		if (target instanceof GObject.Object &&
			!GObject.signal_handler_is_connected(target, id))
			return
		target.disconnect(id)
	} catch (e) {
	}
}

function releaseOwnedProxies(panel) {
	let dateMenu = null
	try {
		dateMenu = panel.statusArea.dateMenu
	} catch (e) {
		return
	}
	const sections = [dateMenu?._clocksItem, dateMenu?._weatherItem]
	for (const section of sections) {
		if (!section)
			continue
		for (const key of ['_clocksProxy', '_proxy']) {
			let proxy = null
			try {
				proxy = section[key]
			} catch (e) {
				continue
			}
			if (!(proxy instanceof Gio.DBusProxy))
				continue
			try {
				GObject.signal_handlers_destroy(proxy)
			} catch (e) {
			}
		}
	}
}

export var MultiMonitorsPanel = (() => {
	let MultiMonitorsPanel = class MultiMonitorsPanel extends Panel.Panel {
		_init(monitorIndex, mmPanelBox) {
			this._mmCapturedConnections = []
			beginSessionCapture(this._mmCapturedConnections)
			try {
				runCaptured(this._mmCapturedConnections, () => {
					super._init()
				})
				for (const entry of this._mmCapturedConnections)
					watchTracked(entry)

				this._mmSessionDrainId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
					this._mmSessionDrainId = 0
					if (!this._mmTornDown)
						endSessionCapture(this._mmCapturedConnections)
					return GLib.SOURCE_REMOVE
				})

				Main.layoutManager.panelBox.remove_child(this)
				mmPanelBox.panelBox.add_child(this)
				this.monitorIndex = monitorIndex
				this.connect('destroy', this._onDestroy.bind(this))
				// this._syncIndicators()
			} catch (e) {
				this._mmTeardown()
				throw e
			}
		}

		_mmTeardown() {
			if (this._mmTornDown)
				return
			this._mmTornDown = true

			if (this._mmSessionDrainId) {
				GLib.source_remove(this._mmSessionDrainId)
				this._mmSessionDrainId = 0
			}
			endSessionCapture(this._mmCapturedConnections)

			releaseOwnedProxies(this)

			const captured = this._mmCapturedConnections
			this._mmCapturedConnections = null
			if (captured) {
				for (const entry of captured)
					disconnectTracked(entry)
			}
		}

		_syncIndicators() {
			// WIP!
			Object.entries(getMainIndicators()).forEach(([key, value]) => {
				try {
					this.addToStatusArea(key, value, 1)
				} catch (e) {
					console.warn("Skipping role: " + key)
				}
			})
		}

		_onDestroy() {
			Main.ctrlAltTabManager.removeGroup(this)
			this._mmTeardown()
		}

		vfunc_get_preferred_width(_forHeight) {
			if (Main.layoutManager.monitors.length > this.monitorIndex)
				return [0, Main.layoutManager.monitors[this.monitorIndex].width]

			return [0, 0]
		}

	}
	return GObject.registerClass(MultiMonitorsPanel)
})()
