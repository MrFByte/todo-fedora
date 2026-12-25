# Super+Alt+T opens the list with the cursor in "New task"
ev "Main.layoutManager.modalDialogGroup.get_children().forEach(d => d.close()); 1" >/dev/null; sleep 1
ev "$I.menu.close(false); Main.overview.hide()" >/dev/null; sleep 1
ev "const C = imports.gi.Clutter; global._kbd = global.stage.context.get_backend().get_default_seat().create_virtual_device(C.InputDeviceType.KEYBOARD_DEVICE); 1" >/dev/null
press() { ev "const C = imports.gi.Clutter; global._kbd.notify_keyval(global.get_current_time() * 1000, C.$1, C.KeyState.$2); 1" >/dev/null; }
press KEY_Super_L PRESSED; press KEY_Alt_L PRESSED; press KEY_t PRESSED; press KEY_t RELEASED
press KEY_Alt_L RELEASED; press KEY_Super_L RELEASED; sleep 1
check "shortcut opens the list" true "$(ev "$I.menu.isOpen")"
check "cursor is in New task" true "$(ev "global.stage.get_key_focus() === $I._titleEntry.clutter_text")"
ev "$I.menu.close(false)" >/dev/null
