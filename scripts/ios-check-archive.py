#!/usr/bin/env python3
"""Looks into an iPhone archive before it goes to App Store Connect, where a build number can be used only once (stdlib only).

  scripts/ios-check-archive.py <Cloudy.xcarchive> <version> <build number>

The app and its three extensions are there with this version and build number, each with its privacy manifest, made for
real iPhones with the iOS 27 SDK or later; none of the Debug build's launch steps is inside; the signature, if any, is whole."""
import os, plistlib, re, subprocess, sys

archive, version, build = sys.argv[1:4]
app = os.path.join(archive, 'Products/Applications/Cloudy.app')
EXTENSIONS = {'CloudyShare': 'io.cloudy.app.share', 'CloudyFiles': 'io.cloudy.app.files', 'CloudyFilesUI': 'io.cloudy.app.filesui'}
failed = 0


def check(name, ok, detail=''):
    global failed
    print(f"  {'ok  ' if ok else 'FAIL'} {name}{'' if ok else f': {detail}'}")
    failed += not ok


def plist(path):
    try:
        with open(path, 'rb') as f: return plistlib.load(f)
    except (OSError, plistlib.InvalidFileException): return {}


def signed(path): return os.path.isdir(os.path.join(path, '_CodeSignature'))


plugins = sorted(p.removesuffix('.appex') for p in (os.listdir(os.path.join(app, 'PlugIns')) if os.path.isdir(os.path.join(app, 'PlugIns')) else []))
check('the three extensions are inside, and nothing else', plugins == sorted(EXTENSIONS), plugins)
for name, bundle_id in {'Cloudy': 'io.cloudy.app', **EXTENSIONS}.items():
    path = app if name == 'Cloudy' else os.path.join(app, 'PlugIns', name + '.appex')
    info = plist(os.path.join(path, 'Info.plist'))
    is_ = (info.get('CFBundleIdentifier'), info.get('CFBundleShortVersionString'), info.get('CFBundleVersion'))
    check(f'{name} is {bundle_id} {version} ({build})', is_ == (bundle_id, version, build), is_)
    sdk = re.fullmatch(r'iphoneos(\d+)\..*', info.get('DTSDKName', ''))
    check(f'{name} is for iPhones, iOS 27 SDK or later', bool(sdk) and int(sdk[1]) >= 27, info.get('DTSDKName'))
    privacy = plist(os.path.join(path, 'PrivacyInfo.xcprivacy'))
    check(f'{name} has its privacy manifest', 'NSPrivacyAccessedAPITypes' in privacy and privacy.get('NSPrivacyTracking') is False, sorted(privacy))
    program = os.path.join(path, name)
    programs = [program] + [os.path.join(path, f) for f in (os.listdir(path) if os.path.isdir(path) else []) if f.endswith('.dylib')]
    check(f'{name} has its program, without the test steps', os.path.isfile(program) and not any(b'CLOUDY_' in open(f, 'rb').read() for f in programs), 'missing, or a Debug build')
if signed(app):
    r = subprocess.run(['codesign', '--verify', '--deep', '--strict', app], capture_output=True, text=True)
    check('the signature is whole', r.returncode == 0, r.stderr.strip()[:400])
else: print('  (not signed)')
print('FAILED' if failed else 'passed')
sys.exit(1 if failed else 0)
