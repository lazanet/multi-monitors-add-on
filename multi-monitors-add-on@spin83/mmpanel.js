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
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as CtrlAltTab from 'resource:///org/gnome/shell/ui/ctrlAltTab.js';
import * as Panel from 'resource:///org/gnome/shell/ui/panel.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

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

export var MultiMonitorsPanel = (() => {
	let MultiMonitorsPanel = class MultiMonitorsPanel extends Panel.Panel {
		_init(monitorIndex, mmPanelBox) {
			St.Widget.prototype._init.call(this, {
				name: 'panel',
				reactive: true,
			});

			this.set_offscreen_redirect(Clutter.OffscreenRedirect.ALWAYS);

			this._sessionStyle = null;
			this._sessionUpdatedId = null;
			this._workareasChangedId = null;
			this._isDestroying = false;

			this.statusArea = {};
			this.menuManager = new PopupMenu.PopupMenuManager(this);

			this._leftBox = new St.BoxLayout({ name: 'panelLeft' });
			this.add_child(this._leftBox);
			this._centerBox = new St.BoxLayout({ name: 'panelCenter' });
			this.add_child(this._centerBox);
			this._rightBox = new St.BoxLayout({ name: 'panelRight' });
			this.add_child(this._rightBox);

			this.connect('button-press-event', this._onButtonPress.bind(this));
			this.connect('touch-event', this._onTouchEvent.bind(this));
			this.connect('destroy', this._onDestroy.bind(this));

			Main.overview.connectObject('showing',
				() => this.add_style_pseudo_class('overview'),
				this);
			Main.overview.connectObject('hiding',
				() => this.remove_style_pseudo_class('overview'),
				this);

			mmPanelBox.panelBox.add_child(this);
			this.monitorIndex = monitorIndex;

			Main.ctrlAltTabManager.addGroup(this,
				_('Top Bar'), 'shell-focus-top-bar-symbolic',
				{ sortGroup: CtrlAltTab.SortGroup.TOP });

			this._sessionUpdatedId = Main.sessionMode.connect('updated', this._updatePanel.bind(this));
			this._workareasChangedId = global.display.connect('workareas-changed', () => this.queue_relayout());
			this._updatePanel();
		}

		_syncIndicators() {
			// WIP!
			Object.entries(getMainIndicators()).forEach(([key, value]) => {
				try {
					this.addToStatusArea(key, value, 1);
				} catch (e) {
					console.warn("Skipping role: " + key);
				}
			})
		}

		_onDestroy() {
			if (this._isDestroying)
				return;

			this._isDestroying = true;

			Main.overview.disconnectObject(this);

			if (this._sessionUpdatedId) {
				Main.sessionMode.disconnect(this._sessionUpdatedId);
				this._sessionUpdatedId = null;
			}

			if (this._workareasChangedId) {
				global.display.disconnect(this._workareasChangedId);
				this._workareasChangedId = null;
			}

			for (let indicator of Object.values(this.statusArea)) {
				try {
					if (indicator.menu)
						this.menuManager.removeMenu(indicator.menu);
					indicator.destroy();
				} catch (e) {
					console.error(e);
				}
			}
			this.statusArea = {};
			this.menuManager = null;

			Main.ctrlAltTabManager.removeGroup(this);
		}

		vfunc_get_preferred_width(_forHeight) {
			if (Main.layoutManager.monitors.length > this.monitorIndex)
				return [0, Main.layoutManager.monitors[this.monitorIndex].width];

			return [0, 0];
		}

	};
	return GObject.registerClass(MultiMonitorsPanel);
})();
