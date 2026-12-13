"""Regression coverage for the release gate, including renamed atlases."""
from pathlib import Path
from subprocess import run
from tempfile import TemporaryDirectory
import sys
import zipfile

here = Path(__file__).resolve().parent
with TemporaryDirectory() as tmp:
    apk = Path(tmp) / 'sample.apk'
    for payload in [b'', '开发测试用户'.encode('utf-16-le'), b'19900000003',
                    '手机人像摄影'.encode(), (here.parent / 'assets/demo/portraits-0.png').read_bytes()]:
        with zipfile.ZipFile(apk, 'w', zipfile.ZIP_DEFLATED) as sample:
            sample.writestr('lib/arm64-v8a/libapp.so', b'AOT')
            sample.writestr('assets/flutter_assets/AssetManifest.bin', b'assets')
            sample.writestr('assets/flutter_assets/renamed', payload)
        result = run([sys.executable, str(here / 'check_release.py'), str(apk)], capture_output=True)
        if payload:
            if not result.returncode or b'Development content in' not in result.stderr:
                raise AssertionError('Undetected demo fixture')
        elif result.returncode:
            raise RuntimeError(result.stderr)
print('Passed clean APK and four contaminated APK cases')
