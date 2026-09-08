import contextlib
import copy
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location('publisher', Path(__file__).with_name('publish.py'))
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)

class PublicationTests(unittest.TestCase):
    def fixture(self):
        version = '0.3.0'
        names = ['latest.yml', 'latest-mac.yml',
                 f'PokeFleet-Desktop-{version}.dmg', f'PokeFleet-Desktop-{version}-arm64.dmg',
                 f'PokeFleet-Desktop-Setup-{version}.exe']
        names += [f'PokeFleet-Desktop-{version}-fixture-{i}.zip' for i in range(8)]
        files = {name: (f'version: {version}\n' if name.endswith('.yml') else name).encode() for name in names}
        request = {'ready': True, 'version': version, 'notes': 'Verified fixture',
                   'assets': {name: {'size': len(value), 'sha512': hashlib.sha512(value).hexdigest()} for name, value in files.items()}, 'archives': []}
        responses = {}
        for i in range(3):
            archive = io.BytesIO()
            with zipfile.ZipFile(archive, 'w') as bundle:
                for name in names[i::3]:
                    bundle.writestr(name, files[name])
            content = archive.getvalue()
            url = f'https://fixture.blob.core.windows.net/installer-{i}.zip'
            responses[url] = content
            request['archives'].append({'url': url, 'sha256': hashlib.sha256(content).hexdigest()})
        for name in ['latest.yml', 'latest-mac.yml']:
            responses[f'https://github.com/{publisher.REPOSITORY}/releases/download/v{version}/{name}'] = files[name]
        return request, responses

    def run_publication(self, request, responses, existing=None):
        events = []
        uploaded = []
        def fake_urlopen(resource, timeout):
            if isinstance(resource, publisher.urllib.request.Request):
                self.assertEqual(resource.get_header('Accept'), 'application/zip')
                self.assertEqual(resource.get_header('User-agent'), 'Mozilla/5.0')
                resource = resource.full_url
            return io.BytesIO(responses[resource])
        def fake_gh(*args, allow_missing=False):
            events.append(args)
            if args[:2] == ('release', 'view'):
                return json.dumps({'databaseId': 42}) if args[-1] == 'databaseId' else (None if existing is None else json.dumps({'databaseId': 42, 'isDraft': existing}))
            if args[:2] == ('release', 'upload'):
                for name in args[6:]:
                    path = Path(name)
                    uploaded.append({'name': path.name, 'size': path.stat().st_size})
            if args[0] == 'api':
                self.assertTrue(args[1].endswith('/releases/42'), 'drafts must resolve by ID, not by a tag ref')
                return json.dumps({'assets': uploaded})
            if args[:2] == ('release', 'edit'):
                self.assertEqual({a['name'] for a in uploaded}, set(request['assets']))
            return ''
        with patch.dict(os.environ, {'GITHUB_REPOSITORY': publisher.REPOSITORY}), patch.object(publisher, 'gh', fake_gh), \
                patch.object(publisher.urllib.request, 'urlopen', fake_urlopen), \
                contextlib.redirect_stdout(io.StringIO()):
            publisher.publish(request)
        return events

    def test_draft_without_tag_publishes_only_after_all_assets(self):
        request, responses = self.fixture()
        events = self.run_publication(request, responses)
        self.assertEqual(sum(e[:2] == ('release', 'create') for e in events), 1)
        self.assertEqual(sum(e[:2] == ('release', 'edit') for e in events), 1)

    def test_resume_existing_draft(self):
        request, responses = self.fixture()
        events = self.run_publication(request, responses, existing=True)
        self.assertFalse(any(e[:2] == ('release', 'create') for e in events))

    def test_reject_changed_asset_and_existing_public_release(self):
        request, responses = self.fixture()
        corrupted = copy.deepcopy(request)
        corrupted['assets']['latest.yml']['sha512'] = '0' * 128
        with self.assertRaisesRegex(ValueError, 'checksum mismatch'):
            self.run_publication(corrupted, responses)
        with self.assertRaisesRegex(ValueError, 'already published'):
            self.run_publication(request, responses, existing=False)

if __name__ == '__main__':
    unittest.main()
