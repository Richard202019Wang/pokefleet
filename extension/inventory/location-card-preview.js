// Only numbered images in published game-ID catalogs are used in this view.
// The companion names catalog contains unambiguous, verified names (checked in tests).
const upstream = 'https://raw.githubusercontent.com/WatWowMap/wwm-uicons/main/background/';
const mirror = 'https://icons.pogomap.fr/wwm-uicons/background/';
const imageName = /^[1-9]\d*\.png$/;
const publicId = /^[1-9]\d*$/;
let bundled, remote;
let warehouseFiles = new Map();

export function updateCardPreviewCatalog(assets, force = false) {
  const next = new Map();
  for (const {source, id, url} of assets) {
    if (!publicId.test(id) || !['wwm', 'lpm'].includes(source)) continue;
    next.set(id, [...(next.get(id) ?? []), url]);
  }
  const changed = next.size !== warehouseFiles.size ||
    [...next].some(([id, urls]) => urls.join('|') !== warehouseFiles.get(id)?.join('|'));
  warehouseFiles = next;
  if (force) remote = null;
  return force || changed;
}

async function getJson(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw Error('背景目录读取失败');
  return response.json();
}

function indexSet(json) {
  return new Set(Array.isArray(json) ? json.filter(file => typeof file === 'string' && imageName.test(file)) : []);
}

function bundledCatalog() {
  return bundled ??= Promise.all([
    getJson(new URL('./catalogs/background.json', import.meta.url).href).then(indexSet).catch(() => new Set()),
    getJson(new URL('./catalogs/location-card-names.json', import.meta.url).href).catch(() => ({})),
  ]);
}

function publicIndex() {
  if (!remote || Date.now() >= remote.expires) {
    const check = { expires: Infinity };
    check.result = getJson(upstream + 'index.json', {
      cache:'no-store', credentials:'omit', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(5000),
    }).then(indexSet).then(files => files.size ? files : null).catch(() => null).then(files => {
      check.expires = Date.now() + (files ? 86400000 : 60000);
      return files;
    });
    remote = check;
  }
  return remote.result;
}

export async function resolveCardPreview(id) {
  if ((typeof id !== 'number' && typeof id !== 'string') ||
      !publicId.test(String(id)) || !Number.isSafeInteger(Number(id))) return { urls: [] };
  const file = id + '.png';
  const [files, names] = await bundledCatalog();
  const known = warehouseFiles.get(String(id)) ?? [];
  let wwm = files.has(file) || known.includes(mirror + file);
  if (!wwm && !known.length) {
    const index = await publicIndex();
    if (!index) return { urls: [], unavailable: true };
    if (!index.has(file)) return { urls: [] };
    wwm = true;
  }
  const result = { urls: [...new Set([...(wwm ? [upstream + file, mirror + file] : []), ...known])] };
  const name = names?.[id];
  if (typeof name === 'string' && name) result.name = name;
  return result;
}
