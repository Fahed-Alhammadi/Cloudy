"""Runs linux/cloudy-badges.py without a file manager, for core/tests/finder.rs.

    python3 harness.py <cloudy-badges.py> <path>=<synced|syncing|error|none> ...

CLOUDY_BADGES_FILE names the finder.json to read. A small stand-in for GLib runs the plugin's own connection code
(the real socket, the real handshake) and asks for each item's emblem, as Nautilus would, until every item has the
expected one or 10 seconds have passed. Prints one line per item; exit code 0 when all came as expected.
"""
import importlib.util
import select
import sys
import time
import types


class FakeGLib:
    PRIORITY_DEFAULT = 0
    IO_IN, IO_OUT, IO_ERR, IO_HUP = 1, 4, 8, 16

    def __init__(self):
        self.next = 0
        self.watches = {}  # id -> (fd, cond, fn)
        self.timers = {}   # id -> (due, fn, args)

    def _id(self):
        self.next += 1
        return self.next

    def idle_add(self, fn, *args):
        return self.timeout_add(0, fn, *args)

    def timeout_add(self, ms, fn, *args):
        i = self._id()
        self.timers[i] = (time.monotonic() + ms / 1000, ms, fn, args)
        return i

    def timeout_add_seconds(self, s, fn, *args):
        return self.timeout_add(s * 1000, fn, *args)

    def io_add_watch(self, fd, _prio, cond, fn):
        i = self._id()
        self.watches[i] = (fd, cond, fn)
        return i

    def source_remove(self, i):
        self.watches.pop(i, None)
        self.timers.pop(i, None)

    def step(self):
        now = time.monotonic()
        for i, (due, ms, fn, args) in list(self.timers.items()):
            if due <= now and i in self.timers:
                del self.timers[i]
                if fn(*args):
                    self.timers[i] = (now + ms / 1000, ms, fn, args)
        rd = [fd for fd, c, _ in self.watches.values() if c & self.IO_IN]
        wr = [fd for fd, c, _ in self.watches.values() if c & self.IO_OUT]
        try:
            r, w, _ = select.select(rd, wr, [], 0.02)
        except (OSError, ValueError):
            r, w = [], []
        for i, (fd, cond, fn) in list(self.watches.items()):
            if i in self.watches and ((fd in r and cond & self.IO_IN) or (fd in w and cond & self.IO_OUT)):
                if not fn(fd, cond):
                    self.watches.pop(i, None)


class Info:
    """What Nautilus passes for an item; the plugin keeps it and invalidates it when the answer comes."""

    def invalidate_extension_info(self):
        pass


def main():
    plugin, wanted = sys.argv[1], [a.rsplit('=', 1) for a in sys.argv[2:]]
    glib = FakeGLib()
    gi = types.ModuleType('gi')
    gi.require_version = lambda *_: None
    repo = types.ModuleType('gi.repository')
    repo.GLib = glib
    repo.GObject = types.SimpleNamespace(GObject=type('GObject', (), {}))
    repo.Nautilus = types.SimpleNamespace(InfoProvider=type('InfoProvider', (), {}))
    gi.repository = repo
    sys.modules['gi'], sys.modules['gi.repository'] = gi, repo
    spec = importlib.util.spec_from_file_location('cloudy_badges', plugin)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    conn = mod.Connection()
    names = {v: k for k, v in mod.EMBLEMS.items()}
    infos = {p: Info() for p, _ in wanted}
    got = {}
    end = time.monotonic() + 10
    while time.monotonic() < end:
        glib.step()
        got = {p: names.get(conn.badge_for(p, infos[p]), 'none') for p, _ in wanted}
        if all(got[p] == w for p, w in wanted):
            break
    for p, _ in wanted:
        print(f'{p}\t{got.get(p, "none")}')
    return 0 if all(got.get(p) == w for p, w in wanted) else 1


if __name__ == '__main__':
    sys.exit(main())
