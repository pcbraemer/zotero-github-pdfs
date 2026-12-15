"""Start a separate, disposable Zotero process. Use only a synthetic group and fake transport."""
from pathlib import Path
import tempfile
import json
import subprocess
import os
import re
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from build import build, MANIFEST


def run(xpi, original=False, received=None, switch=False):
    binary = os.environ.get('ZOTERO_BIN', '/Applications/Zotero.app/Contents/MacOS/zotero')
    with tempfile.TemporaryDirectory(prefix='zotero-pdf-test-') as name:
        base = Path(name).resolve()
        if received:
            for file, contents in received.items():
                (base / file).write_bytes(contents)
        profile, data = base / 'profile', base / 'data'
        extensions = profile / 'extensions'
        extensions.mkdir(parents=True)
        data.mkdir()
        result = base / 'result.json'
        with zipfile.ZipFile(base/'storage-fixture.zip','w',zipfile.ZIP_DEFLATED) as z:
            z.writestr('../outside.pdf', b'not the primary file')
            z.writestr('paper.pdf', b'%PDF-1.6\nCompressed paper\n%%EOF')
            z.writestr('second.pdf', b'not the primary file')
        prefs = {
            "intl.locale.requested": "en-US",
            "extensions.startupScanScopes": 15, "extensions.autoDisableScopes": 0, "extensions.enabledScopes": 5,
            "extensions.zotero.useDataDir": True, "extensions.zotero.dataDir": str(data),
            "extensions.zotero.httpServer.enabled": False, "extensions.zotero.sync.autoSync": False,
            "extensions.zotero.firstRun2": False, "extensions.zotero.firstRunGuidance": False,
            "extensions.zoteroMacWordIntegration.skipInstallation": True,
            "extensions.zoteroOpenOfficeIntegration.skipInstallation": True,
            "extensions.zotero.automaticScraperUpdates": False,
            "extensions.update.enabled": False, "app.update.auto": False,
            "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": 1,
            "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": 1
        }
        if os.environ.get("TEST_DARK") in ("0", "1"):
            prefs["ui.systemUsesDarkTheme"] = int(os.environ["TEST_DARK"])
        (profile / 'user.js').write_text(''.join(f'user_pref("{k}", {json.dumps(v)});\n' for k,v in prefs.items()))
        target = extensions / (MANIFEST['applications']['zotero']['id'] + '.xpi')
        if original:
            target.write_bytes(xpi.read_bytes())
            observer = json.loads(json.dumps(MANIFEST))
            observer.pop('icons')
            observer['name'] = "Smoke observer"
            observer_id = "observer@zotero-plugins.local"
            observer['applications']['zotero']['id'] = observer_id
            with zipfile.ZipFile(extensions / (observer_id + '.xpi'), 'w') as package:
                package.writestr('manifest.json', json.dumps(observer))
                runner = (ROOT / 'tests' / 'installed.js').read_text()
                package.writestr('bootstrap.js', 'const TEST_DIR = ' + json.dumps(str(base)) + ';\n' + runner)
        else:
            with zipfile.ZipFile(xpi) as source, zipfile.ZipFile(target,'w') as package:
                for file in source.namelist():
                    content = source.read(file)
                    if file == 'bootstrap.js':
                        runner = '\n'.join((ROOT / "tests" / f).read_text() for f in
                                           ("fake-github.js", "migrate.js", "replacement.js",
                                            "teammate.js" if received else "zotero_smoke.js"))
                        content += ('\nconst TEST_DIR = ' + json.dumps(str(base)) +
                                    ';\nconst TEST_SWITCH = ' + json.dumps(switch) + ';\n' + runner).encode()
                    package.writestr(file, content)
        args = [binary, '-no-remote', '-profile', str(profile), '-datadir', str(data),
                '-headless', '-ZoteroDebugText']
        with (base / 'log').open('w') as log:
            try:
                subprocess.run(args, stdout=log, stderr=subprocess.STDOUT, timeout=60, cwd=base,
                               env={**os.environ, "MOZ_HEADLESS": "1", "MOZ_NO_REMOTE": "1"})
            except subprocess.TimeoutExpired:
                print('Test process timed out')
        if re.search(rb"fake-zotero-session|synthetic-signature|github_pat_x{20,}|zpdf1_[\w-]{43}", (base / 'log').read_bytes()):
            raise SystemExit("Synthetic token or team key found in debug log")
        if os.environ.get("TEST_SCREENSHOTS"):
            for img in base.glob("*.png"):
                (Path(os.environ["TEST_SCREENSHOTS"]) / img.name).write_bytes(img.read_bytes())
        if not result.exists() or not json.loads(result.read_text()).get('ok'):
            print('\n'.join(line[:280] for line in (base / 'log').read_text(errors='replace').splitlines() if 'Error' in line or 'error:' in line or 'github-pdfs' in line)[-2400:])
            raise SystemExit(result.read_text() if result.exists() else 'No result')
        print(result.read_text())
        if not original and not received:
            return {file:(base/file).read_bytes() for file in
                    ("changes.json", "test-keys.json", "records.json", "tree.json", "moved.json",
                     "flat.json", "marker.bin", "blob.bin", "replacement.json")}


if __name__ == '__main__':
    xpi = build()
    run(xpi, original=True)
    run(xpi)
    sync_fixture = run(xpi, switch=True)
    run(xpi, received=sync_fixture)
