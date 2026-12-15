"""Verify the public release contract using a clean, offline build."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
RELEASES = 'https://github.com/pcbraemer/zotero-github-pdfs/releases'
PLUGIN_ID = 'github-pdfs@zotero-plugins.local'


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        shutil.copy(ROOT / 'build.py', self.root)
        shutil.copytree(ROOT / 'src', self.root / 'src')
        self.path = self.root / 'src' / 'manifest.json'
        self.manifest = json.loads(self.path.read_text())

    def run_build(self, check=True):
        self.path.write_text(json.dumps(self.manifest))
        return subprocess.run([sys.executable, '-B', 'build.py'], cwd=self.root, check=check,
                              text=True, capture_output=True)

    def check_release(self):
        self.run_build()
        version = self.manifest['version']
        tag = 'v' + version
        assets = self.root / 'dist' / tag
        xpi = assets / f'zotero-github-pdfs-{version}.xpi'
        feed = assets / 'updates.json'
        self.assertEqual(set(assets.iterdir()), {xpi, feed})
        with ZipFile(xpi) as package:
            self.assertEqual(set(package.namelist()), {
                'manifest.json', 'settings.xhtml', 'settings.css', 'icon.svg', 'bootstrap.js'
            })
            app = json.loads(package.read('manifest.json'))
            self.assertEqual(app, self.manifest)
        zotero = app['applications']['zotero']
        self.assertEqual(zotero['id'], PLUGIN_ID)
        self.assertEqual(zotero['update_url'], RELEASES + '/latest/download/updates.json')
        self.assertEqual(json.loads(feed.read_bytes()), {'addons': {PLUGIN_ID: {'updates': [{
            'version': version,
            'update_link': f'{RELEASES}/download/{tag}/{xpi.name}',
            'update_hash': 'sha256:' + hashlib.sha256(xpi.read_bytes()).hexdigest(),
            'applications': {'zotero': {
                'strict_min_version': zotero['strict_min_version'],
                'strict_max_version': zotero['strict_max_version'],
            }},
        }]}}})
        return xpi.read_bytes(), feed.read_bytes()

    def test_release_and_repeat_build(self):
        self.assertEqual(self.check_release(), self.check_release())

    def test_next_version_tracks_new_hash_and_compatibility(self):
        old_installer, old_feed = self.check_release()
        self.manifest['version'] = '99.8.7'
        self.manifest['applications']['zotero']['strict_max_version'] = '11.*'
        installer, feed = self.check_release()
        self.assertNotEqual(installer, old_installer)
        self.assertNotEqual(feed, old_feed)

    def test_placeholder_or_wrong_project_is_rejected(self):
        self.manifest['applications']['zotero']['update_url'] = 'https://updates.invalid/updates.json'
        self.assertNotEqual(self.run_build(check=False).returncode, 0)
        self.assertFalse((self.root / 'dist').exists())


if __name__ == '__main__':
    unittest.main()
