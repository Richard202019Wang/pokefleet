"""Build the auditable training metadata snapshot from public source data.
Usage: python build-training-catalog.py <lpm-game-data.json> <gm.json> <en.txt> <zh.txt>
The raw files stay outside the repository; provenance and SHA256 are embedded.
"""
import hashlib, json, pathlib, re, sys, datetime
root = pathlib.Path(__file__).resolve().parents[2]
paths = list(map(pathlib.Path, sys.argv[1:]))
lpm, gm = (json.loads(p.read_text()) for p in paths[:2])
def texts(p):
    return dict(re.findall(r'RESOURCE ID: (\S+)\nTEXT: ([^\n]*)', p.read_text()))
en, zh = map(texts, paths[2:])
identity = json.loads((root/'extension/inventory/catalogs/identity.json').read_text())
forms = identity['forms']
species = {name: int(id) for id, name in identity['species'].items()}
moves = {row['proto']: int(id) for id, row in lpm['moves'].items() if row.get('proto')}
rules = {}
for t in gm:
    s = t.get('data', {}).get('pokemonSettings')
    if not s: continue
    dex = species.get(s['pokemonId'])
    form = forms.get(s.get('form'), 0)
    if not dex: continue
    branches = []
    for b in s.get('evolutionBranch', []):
        if not b.get('evolution'): continue  # temporary/mega evolutions excluded
        branches.append({'dex': species.get(b['evolution']), 'form': forms.get(b.get('form'), 0), 'requirements': b})
    rules[f'{dex}:{form}'] = {'branches': branches, 'quick': [moves[x] for x in s.get('quickMoves', []) if x in moves],
        'charged': [moves[x] for x in s.get('cinematicMoves', []) if x in moves],
        'eliteQuick': [moves[x] for x in s.get('eliteQuickMove', []) if x in moves],
        'eliteCharged': [moves[x] for x in s.get('eliteCinematicMove', []) if x in moves]}
for id, move in lpm['moves'].items():
    key = f'move_name_{int(id):04d}'
    move['nameEn'] = en.get(key, move.get('name', f'#{id}'))
    move['nameZh'] = zh.get(key, '')
for id, mon in lpm['pokemon'].items():
    mon['nameZh'] = zh.get(f'pokemon_name_{int(id):04d}', '')
upgrades = next(t['data']['pokemonUpgrades'] for t in gm if t['templateId'] == 'POKEMON_UPGRADE_SETTINGS')
out = {'version': '2026-09-19', 'fetchedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
    'sources': [{'url': url, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()} for p, url in zip(paths, [
        'https://play.livepokemap.com/api/game_data', 'https://github.com/PokeMiners/game_masters/blob/master/latest/latest.json',
        'https://github.com/PokeMiners/pogo_assets/blob/master/Texts/Latest%20APK/English.txt',
        'https://github.com/PokeMiners/pogo_assets/blob/master/Texts/Latest%20APK/ChineseTraditional.txt'])],
    'pokemon': lpm['pokemon'], 'moves': lpm['moves'], 'branches': lpm['evolution_branches'],
    'rules': rules, 'upgrades': upgrades}
target = root/'extension/inventory/catalogs/training.json'
target.write_text(json.dumps(out, ensure_ascii=False, separators=(',', ':'))+'\n')
print(f'{target.name}: {len(out["pokemon"])} species, {len(out["moves"])} moves, {target.stat().st_size} bytes')
