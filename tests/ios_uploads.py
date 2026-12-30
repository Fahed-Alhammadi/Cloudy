#!/usr/bin/env python3
"""Uploads and Camera Backup of the iPhone app when it is left, on a booted simulator, against a real server (stdlib only).

  tests/ios_uploads.py <simulator id> <Cloudy.app, signed to run locally> <server url> <admin> <password> [picture folder]

The app gets its server through a slow proxy, starts uploading and leaves the screen after a few seconds: iOS must go on
by itself. Then the same with photos, a share sheet that iOS ended, "Check Server Again", and a sign-in that the server ends. Never point it at a real server."""
import json, os, re, socket, subprocess, sys, threading, time, urllib.parse, urllib.request

DEVICE, APP, BASE, ADMIN, PW = sys.argv[1:6]
SHOTS = sys.argv[6] if len(sys.argv) > 6 else None
TARGET = urllib.parse.urlparse(BASE)
PROXY = 18390
failed = 0
rate = [250]  # KB/s towards the server
token = None


def check(name, ok, detail=''):
    global failed
    print(f"  {'ok  ' if ok else 'FAIL'} {name}{'' if ok else ' ' + str(detail)[:400]}", flush=True)
    failed += not ok


def api(method, path, body=None):
    r = urllib.request.Request(BASE + path, method=method, data=None if body is None else json.dumps(body).encode(),
                               headers={'X-Cloudy-Request': '1', 'Content-Type': 'application/json', **({'Authorization': f'Bearer {token}'} if token else {})})
    data = urllib.request.urlopen(r, timeout=20).read()
    return json.loads(data) if data else None


def slow_proxy():
    lock, free = threading.Lock(), [0.0]

    def up(a, b):
        try:
            while d := a.recv(16384):
                with lock:
                    free[0] = max(free[0], time.time()) + len(d) / rate[0] / 1024
                    until = free[0]
                time.sleep(max(0, until - time.time()))
                b.sendall(d)
        except OSError:
            pass
        finally:
            try: b.shutdown(socket.SHUT_WR)
            except OSError: pass

    def down(b, a):
        try:
            while d := b.recv(65536): a.sendall(d)
        except OSError:
            pass
        finally:
            a.close(); b.close()

    s = socket.create_server(('127.0.0.1', PROXY))
    while True:
        a, _ = s.accept()
        b = socket.create_connection((TARGET.hostname, TARGET.port or 80))
        threading.Thread(target=up, args=(a, b), daemon=True).start()
        threading.Thread(target=down, args=(b, a), daemon=True).start()


def simctl(*args, env=None, quiet=False):
    e = {**os.environ, **{f'SIMCTL_CHILD_{k}': v for k, v in (env or {}).items()}}
    r = subprocess.run(['xcrun', 'simctl', *args], env=e, capture_output=True, text=True)
    if r.returncode and not quiet: print('  simctl', args[0], r.stderr.strip()[:300], flush=True)
    return r


def launch(**env):
    # A new process each time: iOS may have started the app again by itself (for its uploads), and that one knows no test steps.
    simctl('launch', '--terminate-running-process', DEVICE, 'io.cloudy.app', env={'CLOUDY_SERVER': f'http://localhost:{PROXY}', 'CLOUDY_TOKEN': token, 'CLOUDY_HANDOVER': '2', **env})


def leave(): simctl('launch', DEVICE, 'com.apple.Preferences')
def back(): simctl('launch', DEVICE, 'io.cloudy.app')


def log(seconds):
    """What the app said lately, for a failure on a machine nobody sees."""
    r = simctl('spawn', DEVICE, 'log', 'show', '--last', f'{seconds}s', '--style', 'compact', '--predicate',
               '(process == "Cloudy" AND eventMessage CONTAINS "CLOUDY") OR (process == "SpringBoard" AND eventMessage CONTAINS "io.cloudy.app" AND '
               '(eventMessage CONTAINS "launch" OR eventMessage CONTAINS "exited"))')
    print('\n'.join('    ' + l[:260] for l in r.stdout.splitlines()[-40:]), flush=True)


def shot(name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        simctl('io', DEVICE, 'screenshot', os.path.join(SHOTS, name + '.png'))


def files(folder): return {n['name']: n for n in api('GET', f'/api/nodes/{folder}')['children']}


def kept():
    """The uploads the app has on disk: from the moment a file is picked until the server has it."""
    data = simctl('get_app_container', DEVICE, 'io.cloudy.app', 'data').stdout.strip()
    folder = os.path.join(data, 'Library/Application Support/BackgroundUploads')
    jobs = []
    for name in os.listdir(folder) if os.path.isdir(folder) else []:
        try: jobs.append(json.load(open(os.path.join(folder, name, 'job.json'))))
        except (OSError, ValueError): pass  # just ended, or not written yet
    return jobs


def copies():
    """What the app gave to iOS and has no answer for yet."""
    return [j['name'] for j in kept() if j.get('handed')]


def alive(): return 'UIKitApplication:io.cloudy.app[' in simctl('spawn', DEVICE, 'launchctl', 'list').stdout


def calm(limit=300):
    """A simulator that just started keeps a small machine so busy that a closed app gets no time at all, and iOS ends it."""
    start, cores = time.time(), os.cpu_count() or 1
    quiet = until(limit, lambda: os.getloadavg()[0] < cores * 1.5)
    print(f"  ({'quiet' if quiet else 'still busy'} after {time.time() - start:.0f} s, load {os.getloadavg()[0]:.1f} on {cores} cores)", flush=True)


def started(name, count):
    """Waits until the app has its test files: a slow machine takes many seconds to get there, and an app left before that has nothing to send."""
    data = simctl('get_app_container', DEVICE, 'io.cloudy.app', 'data').stdout.strip()
    ours = lambda: len([f for f in os.listdir(os.path.join(data, 'tmp')) if f.startswith('upload-' + name)]) + len([j for j in kept() if j['name'].startswith(name)])
    if not until(60, lambda: ours() >= count): print(f'  the app did not start its uploads within a minute ({ours()} of {count} files)', flush=True)


def until(seconds, test):
    end = time.time() + seconds
    while time.time() < end:
        if test(): return True
        time.sleep(1)
    return bool(test())


token = api('POST', '/api/auth/token', {'user': ADMIN, 'password': PW, 'deviceName': 'Upload test'})['token']
root = api('GET', '/api/me')['rootId']
threading.Thread(target=slow_proxy, daemon=True).start()
simctl('install', DEVICE, APP)
calm()

print('== uploads go on when the app is left')
launch(CLOUDY_TAB='1', CLOUDY_UPLOAD_TEST='single:6x2000000', CLOUDY_UPLOAD_NAME='left')
started('left', 6); time.sleep(3); shot('1-uploading')
leave(); left = time.time()
mine = lambda: {k: n for k, n in files(root).items() if k.startswith('left')}
early = len(mine())
done = until(240, lambda: len(mine()) == 6)  # about 50 seconds, more on a machine that is busy with itself
took = time.time() - left
check('all six files arrive', done, sorted(mine()))
check('long after iOS suspended the app (30 seconds)', took > 32, f'{took:.0f} s, {early} before leaving')
check('each with its size', all(n['size'] == 2_000_000 for n in mine().values()), mine())
back(); time.sleep(4); shot('2-back')
check('nothing of them is left to send', until(60, lambda: not kept()) and len(mine()) == 6, (sorted(mine()), kept()))

print('== a file that gets ready after the app was left')
launch(CLOUDY_TAB='1', CLOUDY_UPLOAD_TEST='single:4x3000000', CLOUDY_UPLOAD_NAME='late', CLOUDY_UPLOAD_LATE='12')
started('late', 4); leave()
late = lambda: {k: n for k, n in files(root).items() if k.startswith('late')}
# What an app starts while it is closed, iOS sends when it sees fit (a minute later on a slow machine): so the hand-over
# is checked with the app closed, and the arrival at the latest once it is open again.
handed = until(40, lambda: len(copies()) + len(late()) >= 4)
if handed or alive(): check('is given to iOS without the app', handed, (kept(), sorted(late())))
else: print('  (iOS ended the app before: its files must arrive all the same)')
until(45, lambda: len(late()) == 4)
print(f'  ({len(late())} of 4 had arrived before the app was opened)')
back()
up = until(90, lambda: len(late()) == 4)
check('and all arrive, each once', up and until(15, lambda: not kept()), (sorted(late()), kept()))
if not (handed and up): log(200)

print('== the app ends in the middle of its uploads')
launch(CLOUDY_TAB='1', CLOUDY_UPLOAD_TEST='single:4x3000000', CLOUDY_UPLOAD_NAME='ended')
started('ended', 4); time.sleep(3)
simctl('terminate', DEVICE, 'io.cloudy.app')
ended = lambda: {k: n for k, n in files(root).items() if k.startswith('ended')}
before = len(ended())
check('it ended with files left', before < 4, before)
time.sleep(2); launch()
up = until(120, lambda: len(ended()) == 4)
check('the next start sends the rest, each once', up and until(15, lambda: not kept()) and len(ended()) == 4, (sorted(ended()), kept()))
check('each with its size', all(n['size'] == 3_000_000 for n in ended().values()), ended())
if not up: log(150)

print('== iOS ends the share sheet in the middle')
rate[0] = 1500
group = simctl('get_app_container', DEVICE, 'io.cloudy.app', 'group.io.cloudy.app').stdout.strip()
def leftover(name, server, age, planned=True):
    """What the share sheet leaves: a file, a folder with one inside, and the plan for them."""
    d = os.path.join(group, 'Shares', 'share-' + name)
    os.makedirs(os.path.join(d, 'in', 'Trip'))
    for path, size in ((f'{name}.bin', 400_000), ('in/Trip/inside.bin', 300_000)): open(os.path.join(d, path), 'wb').write(os.urandom(size))
    plan = os.path.join(d, '.cloudy-share-plan-7c1e.json')
    if planned:
        json.dump({'server': server, 'target': root, 'folders': [{'key': 'k', 'name': 'Trip ' + name}],
                   'files': [{'path': f'{name}.bin', 'name': f'{name}.bin', 'size': 400_000}, {'path': 'in/Trip/inside.bin', 'name': 'inside.bin', 'size': 300_000, 'folder': 'k'}]}, open(plan, 'w'))
    os.utime(plan if planned else d, (time.time() - age,) * 2)
    return d
here = f'http://localhost:{PROXY}'
simctl('terminate', DEVICE, 'io.cloudy.app', quiet=True)
gone, other, fresh, never = leftover('shared', here, 60), leftover('elsewhere', 'https://other.example.com', 60), leftover('living', here, 0), leftover('untapped', here, 60, planned=False)
launch()
def trip(name): return (lambda f: [n['size'] for n in files(f['id']).values()] if f else [])(files(root).get('Trip ' + name))
until(12, lambda: 'shared.bin' in files(root) and trip('shared'))
check('a sheet that lives is left alone', os.path.isdir(fresh) and 'living.bin' not in files(root), sorted(files(root)))
check('the app sends what the sheet had left', files(root).get('shared.bin', {}).get('size') == 400_000 and trip('shared') == [300_000], sorted(files(root)))
check('another server\'s goes, one never sent is not sent', not os.path.isdir(other) and not {'elsewhere.bin', 'untapped.bin'} & set(files(root)), sorted(files(root)))
check('and goes on with one that has died since', until(40, lambda: 'living.bin' in files(root) and trip('living') == [300_000] and not kept()), sorted(files(root)))
check('nothing stays of them', not os.path.isdir(gone) and not os.path.isdir(fresh), os.listdir(os.path.join(group, 'Shares')))

print('== photos go on when the app is left')
rate[0] = 1500
simctl('terminate', DEVICE, 'io.cloudy.app', quiet=True)
simctl('privacy', DEVICE, 'grant', 'photos', 'io.cloudy.app')
time.sleep(3)
launch(CLOUDY_BACKUP_LOT='3', CLOUDY_SCRIPT='1:route:backup;2:backup:on:all')
photos = lambda: (lambda f: files(f['id']) if f else {})(files(root).get('Camera Uploads'))
if until(25, lambda: 'Camera Uploads' in files(root)):
    leave(); before = len(photos()); time.sleep(20); away = len(photos())
    back()
    until(60, lambda: len(photos()) >= 6); time.sleep(5); shot('3-photos')
    total = photos()
    check('some photos went up while it was closed', away > before, (before, away))
    check('the open app sends the rest', len(total) >= 6, sorted(total))
    for n in list(total.values())[:3]: api('DELETE', f"/api/nodes/{n['id']}")
    launch(CLOUDY_SCRIPT='1:route:backup;2:backup:again')
    check('"Check Server Again" brings missing ones back', until(40, lambda: set(photos()) == set(total)), sorted(photos()))
else:
    shot('3-photos')
    print('  skipped: this simulator does not give photo access from the command line')
    log(60)

def sign_in(user=ADMIN, password=PW):
    global token
    token = None
    token = api('POST', '/api/auth/token', {'user': user, 'password': password, 'deviceName': 'Upload test'})['token']


def ended_by_server(name):
    """Two files wait when the server ends the sign-in (the device was removed)."""
    rate[0] = 100
    launch(CLOUDY_TAB='1', CLOUDY_UPLOAD_TEST='single:2x3000000', CLOUDY_UPLOAD_NAME=name)
    started(name, 2); time.sleep(1); leave()
    check('iOS has the files', until(20, lambda: len(copies()) == 2), copies())
    api('POST', '/api/auth/revoke')
    back()


shares = lambda: os.listdir(os.path.join(group, 'Shares'))
named = lambda name: sorted(n for n in files(root) if n.startswith(name))
print('== the server ends the sign-in while uploads wait')
simctl('terminate', DEVICE, 'io.cloudy.app', quiet=True)
ended_by_server('out')
leftover('kept', here, 0)  # a share sheet that iOS ends just now
time.sleep(6); shot('4-signed-out')
sign_in(); rate[0] = 1500; time.sleep(8)
check('the files wait on the iPhone, and nothing is sent', len(kept()) == 2 and len(shares()) == 1 and not named('out') + named('kept'), (kept(), shares(), sorted(files(root))))
launch()
check('signed in again they arrive', until(90, lambda: len(named('out')) == 2 and not kept()), (named('out'), kept()))
check('and what the share sheet had left', until(40, lambda: named('kept') and trip('kept') == [300_000] and not shares()), (sorted(files(root)), shares()))
time.sleep(5)
check('each once, with its size', named('out') == ['out1.bin', 'out2.bin'] and named('kept') == ['kept.bin'] and all(files(root)[n]['size'] == 3_000_000 for n in named('out')), sorted(files(root)))

print('== another person signs in')
login = urllib.request.Request(BASE + '/api/login', data=json.dumps({'user': ADMIN, 'password': PW}).encode(), headers={'X-Cloudy-Request': '1', 'Content-Type': 'application/json'})
cookie = urllib.request.urlopen(login, timeout=20).headers['Set-Cookie'].split(';')[0]
other = f'other{int(time.time())}'
urllib.request.urlopen(urllib.request.Request(BASE + '/api/admin/users', data=json.dumps({'id': other, 'password': PW + other, 'displayName': 'Other'}).encode(),
                                              headers={'X-Cloudy-Request': '1', 'Content-Type': 'application/json', 'Cookie': cookie}), timeout=20)
ended_by_server('mine')
time.sleep(6)
check('the files wait', len(kept()) == 2, kept())
sign_in(other, PW + other); rate[0] = 1500
launch(CLOUDY_SCRIPT='4:route:transfers')
check('nothing of them stays', until(20, lambda: not kept() and not shares()), (kept(), shares()))
time.sleep(5); shot('5-another-person')
check('nor is any sent to them', not files(api('GET', '/api/me')['rootId']))
sign_in()
check('or to the first one', not named('mine'), named('mine'))
simctl('uninstall', DEVICE, 'io.cloudy.app')
print('FAILED' if failed else 'passed')
sys.exit(1 if failed else 0)
