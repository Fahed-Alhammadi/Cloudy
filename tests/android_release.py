#!/usr/bin/env python3
"""Checks an Android bundle the way a user meets it, before it goes to Google Play (stdlib, adb, Java and bundletool).

  tests/android_release.py --bundle new.aab --version 1.34.0 --code 64 [--sha256 <sum>] [--previous old.aab]
                           --bundletool bundletool.jar --device emulator-5554
                           --server http://127.0.0.1:8080 --user admin --password <pw> [--pictures folder]

Installs what Google Play would make of the bundle for this device (signed with a key made here and thrown away) and
uses it through the screen, as the release build has no test hooks: sign in, list, open a file, upload one, the version,
sign out. Then the version before is installed and updated while a file still waits to be sent: the sign-in, a folder
kept offline and that file must survive. Needs an emulator that has started and a throwaway server on this machine. The server
gets test files, and the app on the device is removed: never use a real server or a real phone."""
import argparse, hashlib, json, os, re, shutil, socket, struct, subprocess, sys, tempfile, threading, time, urllib.parse, urllib.request, zlib
import xml.etree.ElementTree as ET

APP = 'io.cloudy.app'
a = argparse.ArgumentParser()
for name in ('bundle', 'version', 'code', 'bundletool', 'device', 'server', 'user', 'password'): a.add_argument('--' + name, required=True)
for name in ('sha256', 'previous', 'pictures'): a.add_argument('--' + name)
a.add_argument('--proxy-port', type=int, default=18391)
args = a.parse_args()
ADB = shutil.which('adb') or os.path.join(os.environ['ANDROID_HOME'], 'platform-tools', 'adb')
TARGET = urllib.parse.urlparse(args.server)
WORK = tempfile.mkdtemp(prefix='cloudy-check-')
PHONE_URL = f'http://10.0.2.2:{args.proxy_port}'  # this machine, seen from the emulator
STAMP = str(int(time.time()))
token = None
network = 'on'  # 'on', 'no uploads' (requests that send a file are cut off) or 'off'


class Failed(Exception): pass


def ok(text): print(f'  ok   {text}', flush=True)


def need(text, good, detail=''):
    if not good: raise Failed(f'{text}{": " if detail else ""}{str(detail)[:600]}')
    ok(text)


def until(seconds, test):
    end = time.time() + seconds
    while True:
        if found := test(): return found
        if time.time() > end: return None
        time.sleep(1)


# --- the server, and the way to it ---------------------------------------------------------------------------------
def api(method, path, body=None, raw=False):
    r = urllib.request.Request(args.server + path, method=method, data=body if isinstance(body, bytes) else None if body is None else json.dumps(body).encode(),
                               headers={'X-Cloudy-Request': '1', 'Content-Type': 'application/octet-stream' if isinstance(body, bytes) else 'application/json',
                                        **({'Authorization': f'Bearer {token}'} if token else {})})
    data = urllib.request.urlopen(r, timeout=30).read()
    return data if raw else json.loads(data) if data else None


def on_server(): return {n['name']: n for n in api('GET', f'/api/nodes/{root}')['children']}


def proxy():
    """The app talks to the server through here, so that its connection can be taken away."""
    def pipe(source, target, up):
        try:
            while data := source.recv(65536):
                if network == 'off' or (up and network == 'no uploads' and re.search(rb'(POST|PUT) /api/(uploads|nodes/\d+/files)', data)): break
                target.sendall(data)
        except OSError: pass
        for s in (source, target):
            try: s.shutdown(socket.SHUT_RDWR)
            except OSError: pass

    def serve(phone):
        if network == 'off': return phone.close()
        try: server = socket.create_connection((TARGET.hostname, TARGET.port or 80))
        except OSError: return phone.close()
        threading.Thread(target=pipe, args=(phone, server, True), daemon=True).start()
        threading.Thread(target=pipe, args=(server, phone, False), daemon=True).start()

    listener = socket.create_server(('127.0.0.1', args.proxy_port), backlog=50)
    while True: serve(listener.accept()[0])


# --- the phone -----------------------------------------------------------------------------------------------------
def adb(*cmd, fail=True, binary=False, timeout=180):
    r = subprocess.run([ADB, '-s', args.device, *cmd], capture_output=True, text=not binary, timeout=timeout)
    if fail and r.returncode: raise Failed(f'adb {" ".join(cmd)[:200]}: {(r.stderr or r.stdout)[-600:]}')
    return r.stdout


def shell(cmd, **kw): return adb('shell', cmd, **kw)


def picture(name):
    if not args.pictures: return
    os.makedirs(args.pictures, exist_ok=True)
    with open(os.path.join(args.pictures, name + '.png'), 'wb') as f: f.write(adb('exec-out', 'screencap', '-p', fail=False, binary=True))


def screen():
    """What is on the screen: (text, description, class, clickable, middle x, middle y, top)."""
    for _ in range(4):
        shell('rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml', fail=False)
        try: tree = ET.fromstring(shell('cat /sdcard/ui.xml', fail=False))
        except ET.ParseError: time.sleep(1); continue
        out = []
        for n in tree.iter('node'):
            x1, y1, x2, y2 = map(int, re.findall(r'-?\d+', n.get('bounds')))
            if x2 > x1 and y2 > y1: out.append((n.get('text'), n.get('content-desc'), n.get('class'), n.get('clickable') == 'true', (x1 + x2) // 2, (y1 + y2) // 2, y1))
        return out
    return []


def says(label, nodes=None, part=False):
    match = (lambda t: label in t) if part else (lambda t: t == label)
    return [n for n in (screen() if nodes is None else nodes) if match(n[0] or '') or match(n[1] or '')]


def system_dialog():
    """A slow machine makes the system say that one of its own apps does not answer. Cloudy's own is a failure (see quiet)."""
    nodes = screen()
    if says("isn't responding", nodes, part=True) and not says('Cloudy', nodes, part=True) and (wait := says('Wait', nodes)): tap_at(wait[0])


def wait(label, seconds=40, part=False):
    def look():
        return says(label, part=part) or system_dialog()
    if not (found := until(seconds, look)):
        raise Failed(f'"{label}" never came on the screen. There was: {sorted({t for n in screen() for t in n[:2] if t})}'[:1500])
    return found


def tap_at(node): shell(f'input tap {node[4]} {node[5]}'); time.sleep(1)


def tap(label, seconds=40, part=False, last=False):
    found = wait(label, seconds, part)
    tap_at(max(found, key=lambda n: n[5]) if last else found[0])


def type_in(text): shell("input text '" + text.replace(' ', '%s') + "'"); time.sleep(0.5)


def hide_keyboard():
    if 'mInputShown=true' in shell('dumpsys input_method'): shell('input keyevent BACK'); time.sleep(1)


def swipe_up():
    w, h = map(int, re.findall(r'(\d+)x(\d+)', shell('wm size'))[-1])
    shell(f'input swipe {w // 2} {h * 7 // 10} {w // 2} {h * 3 // 10} 400'); time.sleep(1)


def scroll_to(label, part=False):
    for _ in range(8):
        if found := says(label, part=part): return found[0]
        swipe_up()
    raise Failed(f'"{label}" is not on this screen')


def start(): shell(f'am start -W -n {APP}/.MainActivity'); time.sleep(2)
def stop(): shell(f'am force-stop {APP}')
def tab(name): tap(name, last=True)


def crashes():
    said = adb('logcat', '-b', 'crash', '-d', fail=False)
    events = [l for l in adb('logcat', '-b', 'events', '-d', fail=False).splitlines() if re.search(r'am_(crash|anr)', l) and APP in l]
    return '\n'.join(events + (said.splitlines()[:40] if APP in said else []))


def quiet(what):
    if found := crashes(): raise Failed(f'{what}: the app crashed or hung\n{found[:4000]}')
    ok(f'{what}: no crash')


# --- the bundle ----------------------------------------------------------------------------------------------------
def bundletool(*cmd):
    r = subprocess.run(['java', '-jar', args.bundletool, *cmd], capture_output=True, text=True, timeout=600)
    if r.returncode: raise Failed(f'bundletool {cmd[0]}: {r.stderr[-800:]}')
    return r.stdout.strip()


def manifest(bundle, attribute): return bundletool('dump', 'manifest', f'--bundle={bundle}', f'--xpath=/manifest/@{attribute}').splitlines()[-1]


def apks(bundle, name):
    """The parts Google Play would send to this device, all signed with one throwaway key: so one updates the other."""
    key, out = os.path.join(WORK, 'throwaway.jks'), os.path.join(WORK, name + '.apks')
    if not os.path.exists(key):
        subprocess.run(['keytool', '-genkeypair', '-keystore', key, '-storepass', 'throwaway', '-alias', 'check', '-keyalg', 'RSA', '-keysize', '2048',
                        '-validity', '2', '-dname', 'CN=Throwaway'], check=True, capture_output=True)
    bundletool('build-apks', f'--bundle={bundle}', f'--output={out}', f'--ks={key}', '--ks-pass=pass:throwaway', '--ks-key-alias=check',
               '--key-pass=pass:throwaway', '--connected-device', f'--device-id={args.device}', f'--adb={ADB}')
    return out


def install(file): bundletool('install-apks', f'--apks={file}', f'--device-id={args.device}', f'--adb={ADB}')


def installed():
    said = shell(f'dumpsys package {APP}')
    return tuple(re.search(p, said).group(1) for p in (r'versionName=(\S+)', r'versionCode=(\d+)'))


# --- what a user does ----------------------------------------------------------------------------------------------
def sign_in():
    wait('Server address', 90)
    fields = [n for n in screen() if n[2] == 'android.widget.EditText']
    need('the sign-in page has its three fields', len(fields) == 3, fields)
    for i, text in enumerate((PHONE_URL, args.user, args.password)):
        hide_keyboard()
        tap_at([n for n in screen() if n[2] == 'android.widget.EditText'][i])
        if i == 0: shell('input keyevent MOVE_END'); shell('input keyevent ' + ' '.join(['DEL'] * 12))
        type_in(text)
    hide_keyboard()
    tap('Log in', last=True)
    wait('Files', 60)
    ok('signs in with address, name and password')


def files_page():
    tab('Files')
    wait('Reports')
    wait('Notes.txt')
    ok('lists the files')


def push(name, size):
    """A file on the phone, in Downloads."""
    data = os.urandom(size)
    path = os.path.join(WORK, name)
    with open(path, 'wb') as f: f.write(data)
    adb('push', path, f'/sdcard/Download/{name}')
    shell(f'am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Download/{name}', fail=False)
    return hashlib.sha256(data).hexdigest()


def pick(name):
    """Add → Upload files → the file, in Android's own file picker."""
    tap('Add', last=True)
    tap('Upload files')
    def look():
        nodes = screen()
        if found := says(name, nodes): return found
        # The picker opens where it was last, or at Recent: Downloads is in its side menu.
        if not says('Downloads', nodes) and (menu := says('Show roots', nodes)): tap_at(menu[0]); nodes = screen()
        if downloads := says('Downloads', nodes): tap_at(downloads[-1])
    found = until(40, look)
    if not found: raise Failed(f'{name} is not in the file picker: {sorted({t for n in screen() for t in n[:2] if t})}'[:1200])
    tap_at(found[0])


def arrived(name, sha, seconds=90):
    if not until(seconds, lambda: name in on_server()): raise Failed(f'{name} did not reach the server: {sorted(on_server())}')
    got = hashlib.sha256(api('GET', f'/api/nodes/{on_server()[name]["id"]}/download', raw=True)).hexdigest()
    need(f'{name} is on the server, whole', got == sha, got)
    stem = name.rsplit('.', 1)[0]
    need('and only once', len([n for n in on_server() if n.startswith(stem)]) == 1, sorted(on_server()))


def png():
    """A picture with something to see, 600 x 400."""
    rows = b''.join(b'\0' + b''.join(bytes((60 + x // 4, 120 + y // 4, 230 - x // 6)) for x in range(600)) for y in range(400))
    part = lambda kind, data: struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    return b'\x89PNG\r\n\x1a\n' + part(b'IHDR', struct.pack('>IIBBBBB', 600, 400, 8, 2, 0, 0, 0)) + part(b'IDAT', zlib.compress(rows)) + part(b'IEND', b'')


def kept_folder(when):
    """More → Available offline → the folder kept on the phone, with the file in it."""
    tab('More'); tap_at(scroll_to('Available offline'))
    tap('Reports', 60); wait('Plan.txt', 60)
    ok(f'the folder kept offline is there {when}')
    shell('input keyevent BACK'); time.sleep(1); shell('input keyevent BACK'); time.sleep(1)


def new_install(new):
    print(f'== {args.version}, installed new', flush=True)
    install(new)
    need('the installed app is this version', installed() == (args.version, args.code), installed())
    start()
    wait('Server address', 90); picture('1-sign-in')
    sign_in(); time.sleep(4); picture('2-home')
    files_page(); time.sleep(2); picture('3-files')
    tap('Notes.txt'); wait('Written by the release check', part=True); picture('4-text'); ok('opens a text file')
    shell('input keyevent BACK')
    tap('Picture.png'); time.sleep(5); picture('5-viewer'); quiet('opens a picture')
    shell('input keyevent BACK')
    wait('Reports')
    name = f'picked-{STAMP}.bin'
    sha = push(name, 3_000_000)
    pick(name)
    arrived(name, sha)
    wait(name); time.sleep(1); picture('6-uploaded')
    tab('More'); time.sleep(1); picture('7-more')
    tap_at(scroll_to('About Cloudy'))
    wait(f'Version {args.version}', part=True); picture('8-about'); ok(f'says Version {args.version}')
    shell('input keyevent BACK')
    tab('Home'); tap('Account'); time.sleep(1); picture('9-account')
    tap_at(scroll_to('Log out')); wait('Cancel'); picture('10-sign-out')
    tap('Log out', last=True)
    wait('Server address'); ok('signs out')
    quiet('the whole walk')


def update(old, new, before):
    global network
    print(f'== {before} → {args.version}, with a file that still waits', flush=True)
    shell(f'pm uninstall {APP}', fail=False)
    install(old)
    need('the version before is installed', installed()[0] == before, installed())
    start(); sign_in(); files_page()
    tap('Actions for Reports'); time.sleep(1)
    tap_at(scroll_to('Make available offline')); time.sleep(8)
    if says('Make available offline'): shell('input keyevent BACK')
    kept_folder('before the update')
    tab('Files'); wait('Notes.txt')
    name = f'waiting-{STAMP}.bin'
    sha = push(name, 2_000_000)
    network = 'no uploads'
    pick(name)
    time.sleep(8); picture('11-before-update')
    need('the file waits on the phone', name not in on_server(), sorted(on_server()))
    network = 'off'
    install(new)
    need('the update is installed over it', installed() == (args.version, args.code), installed())
    start(); time.sleep(4)
    if says('Server address'): picture('12-after-update'); raise Failed('the update signed the user out')
    kept_folder('after it, still signed in and without a connection'); picture('12-after-update')
    need('nothing was sent yet', name not in on_server(), sorted(on_server()))
    network = 'on'
    stop(); start()
    arrived(name, sha, 120)
    tab('Files'); wait(name, 60); picture('13-arrived')
    quiet('the update')


code = 1
try:
    sum_ = hashlib.sha256(open(args.bundle, 'rb').read()).hexdigest()
    print(f'== {os.path.basename(args.bundle)}: SHA-256 {sum_}', flush=True)
    if args.sha256: need('it is the bundle that was built', sum_ == args.sha256, f'expected {args.sha256}')
    is_ = (manifest(args.bundle, 'android:versionName'), manifest(args.bundle, 'android:versionCode'))
    need(f'it holds {args.version} ({args.code})', is_ == (args.version, args.code), is_)
    new = apks(args.bundle, 'new')
    token = api('POST', '/api/auth/token', {'user': args.user, 'password': args.password, 'deviceName': 'Release check'})['token']
    root = api('GET', '/api/me')['rootId']
    if 'Reports' not in on_server():
        reports = api('POST', f'/api/nodes/{root}/folders', {'name': 'Reports'})
        api('POST', f'/api/nodes/{reports["id"]}/files', {'name': 'Plan.txt', 'content': 'Kept on the phone.'})
        api('POST', f'/api/nodes/{root}/files', {'name': 'Notes.txt', 'content': 'Written by the release check.\nSecond line.'})
        api('PUT', f'/api/nodes/{root}/files/Picture.png', png())
    threading.Thread(target=proxy, daemon=True).start()
    for scale in ('window_animation_scale', 'transition_animation_scale', 'animator_duration_scale'): shell(f'settings put global {scale} 0')
    shell('svc power stayon true; input keyevent WAKEUP; wm dismiss-keyguard', fail=False)
    shell(f'pm uninstall {APP}', fail=False)
    adb('logcat', '-b', 'all', '-c', fail=False)
    new_install(new)
    if args.previous:
        before, old_code = manifest(args.previous, 'android:versionName'), manifest(args.previous, 'android:versionCode')
        need(f'the version before is {before} ({old_code}), not a newer one', int(old_code) <= int(args.code))
        update(apks(args.previous, 'old'), new, before)
    print('passed')
    code = 0
except (Failed, OSError, subprocess.SubprocessError) as e:
    print(f'  FAIL {e}', flush=True)
    try:
        picture('failed')
        print(crashes()[:4000] or adb('logcat', '-d', '-t', '60', f'--pid={shell(f"pidof {APP}", fail=False).strip() or 0}', fail=False)[-5000:])
    except (Failed, OSError, subprocess.SubprocessError) as e2: print(f'  (no log: {e2})')
    print('FAILED')
finally:
    try: shell(f'pm uninstall {APP}; rm -f /sdcard/ui.xml /sdcard/Download/*-{STAMP}.bin', fail=False)
    except (OSError, subprocess.SubprocessError): pass
    shutil.rmtree(WORK, ignore_errors=True)
sys.exit(code)
