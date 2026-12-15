"""Build a Zotero installer, its GitHub release update manifest and optional source snapshot."""
import argparse
import hashlib
import json
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"
MANIFEST = json.loads((SRC / "manifest.json").read_text())
MODULES = ("github", "team", "sync", "storage", "zotero", "replacement", "settings", "bootstrap")
ASSETS = ("manifest.json", "icon.svg", "settings.xhtml", "settings.css")
NAME = f'zotero-github-pdfs-{MANIFEST["version"]}'
RELEASES = 'https://github.com/pcbraemer/zotero-github-pdfs/releases'
UPDATE_FILE = 'updates.json'


def bootstrap():
    return '"use strict";\n' + '\n'.join(
        f'\n// {name}.js\n' + (SRC / f'{name}.js').read_text() for name in MODULES
    )


def archive(filename, files):
    path = ROOT / 'dist' / filename
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, 'w') as package:
        for name, data in files.items():
            entry = ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            package.writestr(entry, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(path) as package:
        if package.testzip() is not None:
            raise ValueError(f'Corrupt archive: {filename}')
    print(hashlib.sha256(path.read_bytes()).hexdigest(), path.name)
    return path


def update_manifest(manifest, xpi):
    """Advertise exactly this installer, even if Latest changes during an update."""
    app = manifest['applications']['zotero']
    version = manifest['version']
    update = {
        'version': version,
        'update_link': f'{RELEASES}/download/v{version}/{xpi.name}',
        'update_hash': 'sha256:' + hashlib.sha256(xpi.read_bytes()).hexdigest(),
        'applications': {'zotero': {k: app[k] for k in ('strict_min_version', 'strict_max_version')}},
    }
    return {'addons': {app['id']: {'updates': [update]}}}


def build():
    if not re.fullmatch(r'[0-9][0-9A-Za-z._-]*', MANIFEST['version']):
        raise ValueError('Invalid release version')
    if MANIFEST['applications']['zotero']['update_url'] != f'{RELEASES}/latest/download/{UPDATE_FILE}':
        raise ValueError('The installer and GitHub update feed do not agree')
    files = {f: (SRC / f).read_bytes() for f in ASSETS}
    if json.loads(files['manifest.json']) != MANIFEST:
        raise ValueError('Manifest changed during the build. Run again.')
    files['bootstrap.js'] = bootstrap().encode()
    tag = 'v' + MANIFEST['version']
    xpi = archive(Path(tag) / (NAME + '.xpi'), files)
    updates = update_manifest(MANIFEST, xpi)
    feed = xpi.with_name(UPDATE_FILE)
    feed.write_bytes((json.dumps(updates, indent=2) + '\n').encode())
    print(f'Attach {xpi.name} and {feed.name} from dist/{tag}/ to release {tag}.')
    return xpi


def source():
    paths = ['.gitignore', 'README.md', 'build.py',
             'docs/SETUP.md', 'docs/DEVELOPMENT.md',
             'docs/setup.png', 'docs/preview.png', 'docs/connected.png', 'docs/join.png',
             'docs/personal.png', 'docs/switch.png',
             'docs/local-review.png', 'docs/review.png', 'docs/replaced.png',
             'docs/folders.png', 'docs/move.png', 'docs/transfer.png', 'docs/organize.png',
             'tests/replacement.js', 'tests/replacement.test.js', 'tests/switch.test.js',
             'tests/migrate.js', 'tests/transfer.test.js', 'tests/collections.test.js',
             'tests/installed.js', 'tests/teammate.js', 'tests/fake-github.js', 'tests/sync.test.js', 'tests/team.test.js', 'tests/volume.js',
             'tests/zotero_smoke.py', 'tests/zotero_smoke.js', 'tests/test_release.py']
    paths.extend('src/' + filename for filename in ASSETS)
    paths.extend(f'src/{module}.js' for module in MODULES)
    return archive(NAME + '-source.zip', {
        f'{NAME}/{p}': (ROOT / p).read_bytes() for p in paths
    })


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', action='store_true', help='also package the release sources')
    args = parser.parse_args()
    build()
    if args.source:
        source()
