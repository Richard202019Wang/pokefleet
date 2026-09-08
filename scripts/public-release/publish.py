"""Publish already-verified desktop binaries. Does not build or access private source."""
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
import zipfile

REPOSITORY = 'Richard202019Wang/pokefleet-releases'

def digest(path, algorithm):
    h = hashlib.new(algorithm)
    with path.open('rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()

def gh(*args, allow_missing=False):
    result = subprocess.run(['gh', *args], check=False, text=True, capture_output=True)
    if result.returncode:
        if allow_missing and ('Not Found' in result.stderr or 'release not found' in result.stderr.lower()):
            return None
        raise RuntimeError('GitHub release command failed: ' + result.stderr[:500])
    return result.stdout

def publish(request):
    if request.get('ready') is not True:
        print('Publication workflow verified; waiting for a verified release request.')
        return
    if os.environ.get('GITHUB_REPOSITORY') != REPOSITORY:
        raise ValueError('Unexpected publishing repository')
    version = request['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        raise ValueError('Invalid stable version')
    tag = 'v' + version
    expected = request['assets']
    required = {f'PokeFleet-Desktop-{version}.dmg', f'PokeFleet-Desktop-{version}-arm64.dmg',
                f'PokeFleet-Desktop-Setup-{version}.exe', 'latest.yml', 'latest-mac.yml'}
    if len(expected) != 13 or not required <= set(expected):
        raise ValueError('Incomplete release asset list')
    for name, info in expected.items():
        if Path(name).name != name or not re.fullmatch(r'[A-Za-z0-9._-]+', name):
            raise ValueError('Unsafe release filename')
        if not re.fullmatch(r'[a-f0-9]{128}', info['sha512']) or not 0 < info['size'] < 400_000_000:
            raise ValueError('Invalid release checksum or size')
    archives = request['archives']
    if len(archives) != 3:
        raise ValueError('Expected Intel, Apple Silicon and Windows archives')
    with tempfile.TemporaryDirectory(prefix='pokefleet-release-') as tmp:
        root = Path(tmp)
        assets = root / 'assets'
        assets.mkdir()
        def download(item):
            url = item['url']
            parsed = urllib.parse.urlparse(url)
            if parsed.scheme != 'https' or not (parsed.hostname or '').endswith(('.oaiusercontent.com', '.blob.core.windows.net')):
                raise ValueError('Unexpected binary delivery host')
            if not re.fullmatch(r'[a-f0-9]{64}', item['sha256']):
                raise ValueError('Invalid archive digest')
            target = root / (item['sha256'] + '.zip')
            # No URL or response body is printed: these are short-lived binary links.
            try:
                download_request = urllib.request.Request(url, headers={
                    'User-Agent': 'Mozilla/5.0', 'Accept': 'application/zip',
                })
                with urllib.request.urlopen(download_request, timeout=60) as response, target.open('wb') as out:
                    total = 0
                    while block := response.read(1024 * 1024):
                        total += len(block)
                        if total > 800_000_000:
                            raise ValueError('Archive exceeds size limit')
                        out.write(block)
            except Exception:
                raise RuntimeError('Binary download failed or expired; submit fresh delivery links') from None
            if digest(target, 'sha256') != item['sha256']:
                raise ValueError('Archive checksum mismatch')
            return target
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            downloaded = list(pool.map(download, archives))
        for archive in downloaded:
            with zipfile.ZipFile(archive) as source:
                for entry in source.infolist():
                    if entry.is_dir():
                        continue
                    name = Path(entry.filename).name.replace(' ', '-')
                    if name not in expected or entry.file_size != expected[name]['size']:
                        raise ValueError('Unexpected archive entry: ' + name)
                    target = assets / name
                    with source.open(entry) as content:
                        if target.exists():
                            h = hashlib.sha512()
                            for block in iter(lambda: content.read(1024 * 1024), b''):
                                h.update(block)
                            if h.hexdigest() != expected[name]['sha512']:
                                raise ValueError('Conflicting duplicate manifest')
                        else:
                            with target.open('wb') as out:
                                shutil.copyfileobj(content, out)
        if set(p.name for p in assets.iterdir()) != set(expected):
            raise ValueError('Missing release assets')
        for name, info in expected.items():
            if digest(assets / name, 'sha512') != info['sha512']:
                raise ValueError('Asset checksum mismatch: ' + name)
        for name in ['latest.yml', 'latest-mac.yml']:
            if not re.search(r'^version:\s*[\'"]?' + re.escape(version) + r'[\'"]?\s*$', (assets/name).read_text(), re.M):
                raise ValueError('Update manifest version mismatch')
        previous = gh('release', 'view', tag, '--repo', REPOSITORY, '--json', 'isDraft,databaseId', allow_missing=True)
        if previous and not json.loads(previous)['isDraft']:
            raise ValueError('This version is already published; never overwrite a public version')
        notes = root / 'release-notes.md'
        notes.write_text(request['notes'], encoding='utf-8')
        if not previous:
            gh('release', 'create', tag, '--repo', REPOSITORY, '--title', f'PokeFleet Desktop {version}', '--notes-file', str(notes), '--draft')
        gh('release', 'upload', tag, '--repo', REPOSITORY, '--clobber', *[str(assets/name) for name in sorted(expected)])
        release_id = json.loads(gh('release', 'view', tag, '--repo', REPOSITORY, '--json', 'databaseId'))['databaseId']
        if not isinstance(release_id, int) or release_id < 1:
            raise ValueError('Invalid draft release ID')
        draft = json.loads(gh('api', f'repos/{REPOSITORY}/releases/{release_id}'))
        uploaded = {a['name']: a['size'] for a in draft['assets']}
        if uploaded != {name: info['size'] for name, info in expected.items()}:
            raise ValueError('Uploaded asset list does not match the verified build')
        gh('release', 'edit', tag, '--repo', REPOSITORY, '--draft=false', '--latest')
        for manifest in ['latest.yml', 'latest-mac.yml']:
            public_url = f'https://github.com/{REPOSITORY}/releases/download/{tag}/{manifest}'
            for attempt in range(5):
                try:
                    with urllib.request.urlopen(public_url, timeout=60) as response:
                        public_bytes = response.read()
                    break
                except Exception:
                    if attempt == 4:
                        raise RuntimeError('Release published, but public update feed is not yet reachable') from None
                    time.sleep(3)
            if hashlib.sha512(public_bytes).hexdigest() != expected[manifest]['sha512']:
                raise ValueError('Public updater manifest verification failed')
        print(f'Published {tag}: all 13 assets and both anonymous update feeds verified.')

if __name__ == '__main__':
    publish(json.loads(Path('release-request.json').read_text(encoding='utf-8')))
