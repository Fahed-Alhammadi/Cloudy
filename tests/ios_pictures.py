#!/usr/bin/env python3
"""Pictures of the iPhone app's main screens, light and dark, on a booted simulator, to be looked at (stdlib only).

  tests/ios_pictures.py <simulator id> <Cloudy.app, a Debug build signed to run locally> <server url> <admin> <password> <picture folder>

Makes an account with a few files on the server and opens each screen with the Debug build's launch steps (ios/README.md).
It fails when the app does not stay open or a screen never comes to rest (a spinner that does not end), never because
of how something looks. Never point it at a real server."""
import json, os, struct, subprocess, sys, tempfile, time, urllib.request, zlib

DEVICE, APP, BASE, ADMIN, PW, OUT = sys.argv[1:7]
ID = 'io.cloudy.app'
USER, USER_PW = f'pictures{int(time.time())}', 'pictures-password'


def http(method, path, body=None, auth=None):
    data = body if isinstance(body, bytes) else None if body is None else json.dumps(body).encode()
    kind = 'application/octet-stream' if isinstance(body, bytes) else 'application/json'
    return urllib.request.urlopen(urllib.request.Request(BASE + path, method=method, data=data, headers={'X-Cloudy-Request': '1', 'Content-Type': kind, **(auth or {})}), timeout=20)


def api(method, path, body=None, auth=None):
    data = http(method, path, body, auth).read()
    return json.loads(data) if data else None


def simctl(*args, env=None):
    return subprocess.run(['xcrun', 'simctl', *args], env={**os.environ, **{f'SIMCTL_CHILD_{k}': v for k, v in (env or {}).items()}}, capture_output=True, text=True)


def png(r, g, b):
    rows = b''.join(b'\0' + b''.join(bytes(((r + x // 5) % 256, (g + y // 5) % 256, b)) for x in range(400)) for y in range(300))
    part = lambda kind, data: struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    return b'\x89PNG\r\n\x1a\n' + part(b'IHDR', struct.pack('>IIBBBBB', 400, 300, 8, 2, 0, 0, 0)) + part(b'IDAT', zlib.compress(rows)) + part(b'IEND', b'')


def seed():
    """The account with its files, and a folder that the admin shares with it. Returns its token."""
    login = http('POST', '/api/login', {'user': ADMIN, 'password': PW})
    admin = {'Cookie': login.headers['Set-Cookie'].split(';')[0]}
    api('POST', '/api/admin/users', {'id': USER, 'password': USER_PW, 'displayName': 'Sam Rivers'}, admin)
    top = api('GET', '/api/me', auth=admin)['rootId']
    team = api('POST', f"/api/nodes/{top}/folders", {'name': f'Team {USER[8:]}'}, admin)
    api('POST', f"/api/nodes/{team['id']}/shares", {'type': 'user', 'shareWith': USER}, admin)
    for i in range(1, 15):  # enough of them to scroll the Shared tab
        more = api('POST', f"/api/nodes/{top}/folders", {'name': f'Team {USER[8:]} {i}'}, admin)
        api('POST', f"/api/nodes/{more['id']}/shares", {'type': 'user', 'shareWith': USER}, admin)
    token = api('POST', '/api/auth/token', {'user': USER, 'password': USER_PW, 'deviceName': 'Pictures'})['token']
    me = {'Authorization': f'Bearer {token}'}
    root = api('GET', '/api/me', auth=me)['rootId']
    for name in ('Holidays', 'Projects'): api('POST', f'/api/nodes/{root}/folders', {'name': name}, me)
    note = api('POST', f'/api/nodes/{root}/files', {'name': 'Notes.txt', 'content': 'Call the garage.\nBook the train.'}, me)
    for name, data in {'Beach.png': png(40, 120, 220), 'Garden.png': png(60, 150, 70), 'Budget.xlsx': os.urandom(48_000), 'Clip.mp4': os.urandom(90_000),
                       'Offer.pdf': os.urandom(30_000), 'Song.mp3': os.urandom(60_000)}.items(): api('PUT', f'/api/nodes/{root}/files/{name}', data, me)
    api('POST', f"/api/nodes/{note['id']}/favorite", {}, me)
    return token


def alive(): return f'UIKitApplication:{ID}[' in simctl('spawn', DEVICE, 'launchctl', 'list').stdout


def picture(name, wait):
    """Taken once two in a row are the same: a slow machine is still loading after the time the steps need. A screen that
    still moves after all the tries is stuck on its spinner (Home was, and this script said ok)."""
    time.sleep(wait)
    path, last, still = os.path.join(OUT, name + '.png'), None, False
    for _ in range(30):
        with tempfile.TemporaryDirectory() as d:
            shot = os.path.join(d, 'shot.png')
            simctl('io', DEVICE, 'screenshot', shot)
            now = open(shot, 'rb').read() if os.path.exists(shot) else None
        still = bool(now) and now == last
        if still: break
        last = now
        time.sleep(1.5)
    if last: open(path, 'wb').write(last)
    wrong = 'no picture, or the app has ended' if not last or not alive() else '' if still else 'still moving at the end: is it loading for ever?'
    print(f"  {'FAIL' if wrong else 'ok  '} {name}{': ' + wrong if wrong else ''}", flush=True)
    return not wrong


def launch(**env): simctl('launch', '--terminate-running-process', DEVICE, ID, env={'CLOUDY_SERVER': BASE, **env})


os.makedirs(OUT, exist_ok=True)
token, good = seed(), True
simctl('install', DEVICE, APP)
simctl('status_bar', DEVICE, 'override', '--time', '9:41', '--batteryState', 'charged', '--batteryLevel', '100', '--wifiBars', '3')
SCREENS = [  # name, seconds the steps take, launch steps
    ('2-home', 5, {'CLOUDY_TAB': '0'}),
    ('3-files', 5, {'CLOUDY_TAB': '1'}),
    ('4-file-menu', 10, {'CLOUDY_TAB': '1', 'CLOUDY_SCRIPT': '3:open:Notes.txt;3:actions'}),
    ('5-selection', 7, {'CLOUDY_TAB': '1', 'CLOUDY_SCRIPT': '3:select:3'}),
    ('6-add', 7, {'CLOUDY_TAB': '1', 'CLOUDY_SCRIPT': '3:add'}),
    ('7-photos', 5, {'CLOUDY_TAB': '2'}),
    ('8-shared', 5, {'CLOUDY_TAB': '3'}),
    ('8-shared-scrolled', 8, {'CLOUDY_TAB': '3', 'CLOUDY_SCRIPT': '4:scroll:230'}),
    ('9-more', 5, {'CLOUDY_TAB': '4'}),
    ('9-transfers', 6, {'CLOUDY_TAB': '4', 'CLOUDY_SCRIPT': '2:route:transfers'}),
]
# The sign-in screen first, in both looks: afterwards the app is signed in.
for look in ('light', 'dark'):
    simctl('ui', DEVICE, 'appearance', look)
    launch()
    good &= picture(f'{look}-1-sign-in', 6)
for look in ('light', 'dark'):
    simctl('ui', DEVICE, 'appearance', look)
    for name, wait, steps in SCREENS:
        launch(CLOUDY_TOKEN=token, **steps)
        good &= picture(f'{look}-{name}', wait)
# The server ends the sign-in, so that the app signs itself out and takes its place in the Files app away.
api('POST', '/api/auth/revoke', auth={'Authorization': f'Bearer {token}'})
launch(); time.sleep(8)
simctl('uninstall', DEVICE, ID)
simctl('status_bar', DEVICE, 'clear'); simctl('ui', DEVICE, 'appearance', 'light')
print('passed' if good else 'FAILED')
sys.exit(not good)
