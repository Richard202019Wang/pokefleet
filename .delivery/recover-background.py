"""Recover a transfer baseline from public image data; never update any ref."""
import concurrent.futures
import hashlib
import io
import json
import math
import pathlib
import time
import urllib.parse
import urllib.request
import numpy as np
from PIL import Image

recipe = json.loads(pathlib.Path('.delivery/background-recipe.json').read_text())
out = pathlib.Path('/tmp/pokefleet-delivery')
out.mkdir(parents=True, exist_ok=True)

def fingerprint(payload):
    im = Image.open(io.BytesIO(payload)).convert('RGBA')
    rgba = np.asarray(im, dtype=np.float64)
    a = rgba[:, :, 3:4] / 255
    rgb = rgba[:, :, :3] * a + 255 * (1 - a)
    def sample(size):
        values = []
        for y in range(size):
            for x in range(size):
                block = rgb[math.ceil(y * im.height / size):math.ceil((y + 1) * im.height / size), math.ceil(x * im.width / size):math.ceil((x + 1) * im.width / size)]
                values.extend(np.floor(block.mean(axis=(0, 1)) + 0.5).astype(int).tolist())
        return values
    return {'sha256': hashlib.sha256(payload).hexdigest(), 'pixelHash': hashlib.sha256(im.tobytes()).hexdigest(), 'width': im.width, 'height': im.height, 'preview': sample(16), 'detail': sample(32)}

def recover(item):
    category, key, url = item
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'PokeFleet-source-recovery/0.3.35'})
            with urllib.request.urlopen(req, timeout=30) as response:
                payload = response.read(16 * 1024 * 1024)
            return category, key, fingerprint(payload), None
        except Exception as exc:
            error = f'{type(exc).__name__}: {exc}'
            if attempt < 2:
                time.sleep(attempt + 1)
    return category, key, None, error

items = [('game', k, recipe['gameSource'] + urllib.parse.quote(k + '.png')) for k in recipe['game']]
items += [('catalog', k, recipe['catalogSource'] + urllib.parse.quote(k)) for k in recipe['catalog']]
values = {'game': {}, 'catalog': {}}
failures = []
with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
    for category, key, value, error in pool.map(recover, items):
        if error:
            failures.append({'category': category, 'key': key, 'error': error})
        else:
            values[category][key] = value
result = {k: recipe[k] for k in ['schema', 'updatedAt', 'checkedAt', 'gameSource', 'catalogSource']}
for category in ['game', 'catalog']:
    result[category] = {k: values[category][k] for k in recipe[category] if k in values[category]}
result['verified'] = {}
for key, game_id in recipe['verified'].items():
    if key not in result['catalog'] or str(game_id) not in result['game']:
        continue
    result['verified'][key] = {'id': game_id, 'method': 'reviewed-image', 'catalogHash': result['catalog'][key]['sha256'], 'gameHash': result['game'][str(game_id)]['sha256']}
data = json.dumps(result, separators=(',', ':')).encode()
(out / 'reconstructed-background.json').write_bytes(data)
report = {'game': len(result['game']), 'catalog': len(result['catalog']), 'failures': failures, 'sha256': hashlib.sha256(data).hexdigest(), 'expected_sha256': recipe['expected_sha256']}
report['exact_match'] = report['sha256'] == report['expected_sha256']
(out / 'background-report.json').write_text(json.dumps(report, indent=2))
print(json.dumps(report))
