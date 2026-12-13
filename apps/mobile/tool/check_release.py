"""Inspect actual AOT and assets in an APK/AAB/IPA or unpacked Runner.app."""
from pathlib import Path
import hashlib
import re
import sys
import zipfile

mobile = Path(__file__).resolve().parents[1]
root = mobile.parents[1]
fixture = (root / 'apps/api/scripts/demo-profiles.ts').read_text().split('const lessons = [', 1)[1].split('];', 1)[0]
lessons = re.findall(r"\['([^']+)', '([^']+)'\]", fixture)
if not lessons:
    sys.exit("Missing demo fixture inventory")
markers = ['asset://demo-avatar/', 'assets/demo/', 'mock-mobile-', 'LocalDemoOnly123!',
           '模拟器达人', '模拟器买家', '移动端验收达人', '移动端验收买家',
           '开发测试用户', '开发测试达人', '开发环境验证码 123456']
markers.extend('1990000000' + str(i) for i in range(1, 7))
markers.extend(value for lesson in lessons for value in lesson)
needles = [s.encode(codec) for s in markers for codec in ('utf8', 'utf-16-le')]
atlases = {hashlib.sha256(p.read_bytes()).digest() for p in (mobile / 'assets/demo').glob('*.png')}
if len(atlases) < 2:
    sys.exit('Missing portrait inventory')


def inspect(name, data):
    if (re.search(r'assets/demo/|portraits-[0-9]+\.png|demo-profiles|0001_development', name)
            or hashlib.sha256(data).digest() in atlases
            or any(part in data for part in needles)):
        sys.exit('Development content in ' + name)


def contents(path):
    if path.is_dir():
        for f in path.rglob('*'):
            if f.is_file():
                yield f.relative_to(path).as_posix(), f.read_bytes()
    else:
        with zipfile.ZipFile(path) as archive:
            for item in archive.infolist():
                yield item.filename, archive.read(item)


for cfg in [mobile / 'pubspec.yaml', *sorted((root / 'deploy').rglob('*.env.example'))]:
    inspect(str(cfg), cfg.read_bytes())
    if re.search(r'(?im)^\s*(MOCK_MODE|DEMO_\w+|M8_SMOKE)\s*=\s*["\x27]?(true|1|yes)', cfg.read_text()):
        sys.exit('Demo flag in ' + str(cfg))

if len(sys.argv) != 2:
    sys.exit('Usage: python3 tool/check_release.py <release artifact>')
found_assets = found_aot = False
for name, data in contents(Path(sys.argv[1])):
    found_assets |= name.endswith('flutter_assets/AssetManifest.bin')
    found_aot |= name.endswith(('/libapp.so', 'App.framework/App'))
    if 'flutter_assets/' in name or name.endswith(('/libapp.so', 'App.framework/App', '.dex',
                                                    '.json', '.env', '.plist', '.png', '.xml')):
        inspect(name, data)
if not (found_assets and found_aot):
    sys.exit('No Flutter AOT or asset manifest')
print('Release inspection passed: no demo atlas, profiles, services or seed accounts')
