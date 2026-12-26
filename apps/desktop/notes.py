#!/usr/bin/env python3
"""A notification server for the bus of nested.sh: prints each notification, and presses a button when told to.
    python3 notes.py [--press allow] [--secs N]     (DBUS_SESSION_BUS_ADDRESS says which bus)"""
import argparse, json, sys
from gi.repository import Gio, GLib

a = argparse.ArgumentParser()
a.add_argument('--press')
a.add_argument('--secs', type=float, default=60)
a = a.parse_args()
XML = """<node><interface name="org.freedesktop.Notifications">
<method name="Notify"><arg type="s" direction="in"/><arg type="u" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="as" direction="in"/><arg type="a{sv}" direction="in"/><arg type="i" direction="in"/><arg type="u" direction="out"/></method>
<method name="CloseNotification"><arg type="u" direction="in"/></method>
<method name="GetCapabilities"><arg type="as" direction="out"/></method>
<method name="GetServerInformation"><arg type="s" direction="out"/><arg type="s" direction="out"/><arg type="s" direction="out"/><arg type="s" direction="out"/></method>
<signal name="ActionInvoked"><arg type="u"/><arg type="s"/></signal>
<signal name="NotificationClosed"><arg type="u"/><arg type="u"/></signal>
</interface></node>"""
NAME, PATH = 'org.freedesktop.Notifications', '/org/freedesktop/Notifications'
last = 0


def call(conn, sender, path, iface, method, params, inv):
    global last
    p = params.unpack()
    if method == 'Notify':
        last = p[1] or last + 1
        n = last
        print(json.dumps({'id': n, 'title': p[3], 'body': p[4], 'actions': p[5], 'hints': sorted(p[6]), 'expires': p[7]}, ensure_ascii=False), flush=True)
        inv.return_value(GLib.Variant('(u)', (n,)))
        # Allow and Deny name the request they are about: `allow req-1`.
        key = next((k for k in p[5][::2] if a.press and k.split(' ')[0] == a.press), None)
        if key:
            GLib.timeout_add(500, lambda: conn.emit_signal(None, PATH, NAME, 'ActionInvoked', GLib.Variant('(us)', (n, key))) and False)
    elif method == 'CloseNotification':
        print(json.dumps({'closed': p[0]}), flush=True)
        inv.return_value(None)
        conn.emit_signal(None, PATH, NAME, 'NotificationClosed', GLib.Variant('(uu)', (p[0], 3)))
    elif method == 'GetCapabilities':
        inv.return_value(GLib.Variant('(as)', (['actions', 'body', 'body-markup'],)))
    else:
        inv.return_value(GLib.Variant('(ssss)', ('notes.py', 'gjetr', '1', '1.2')))


node = Gio.DBusNodeInfo.new_for_xml(XML)
loop = GLib.MainLoop()
Gio.bus_own_name(Gio.BusType.SESSION, NAME, Gio.BusNameOwnerFlags.NONE, lambda c, n: c.register_object(PATH, node.interfaces[0], call, None, None), None, lambda *_: sys.exit('the name is taken'))
GLib.timeout_add(int(a.secs * 1000), loop.quit)
loop.run()
