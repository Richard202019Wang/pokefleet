// Only numbered images in a WWM index correspond to game Location Card IDs.
// The companion names catalog contains unambiguous, verified names (checked in tests).
const upstream = 'https://raw.githubusercontent.com/WatWowMap/wwm-uicons/main/background/';
const mirror = 'https://icons.pogomap.fr/wwm-uicons/background/';
const imageName = /^[1-9]\d*\.png$/;
const publicId = /^[1-9]\d*$/;
let bundled, remote;
let retryIndexAfter = 0;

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
  if (!remote || Date.now() >= retryIndexAfter) {
    retryIndexAfter = Infinity;
    remote = getJson(upstream + 'index.json', {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(5000),
    }).then(indexSet).catch(() => new Set()).then(files => {
      retryIndexAfter = Date.now() + (files.size ? 86400000 : 60000);
      return files;
    });
  }
  return remote;
}

export async function resolveCardPreview(id) {
  if ((typeof id !== 'number' && typeof id !== 'string') ||
      !publicId.test(String(id)) || !Number.isSafeInteger(Number(id))) return { urls: [] };
  const file = id + '.png';
  const [files, names] = await bundledCatalog();
  if (!files.has(file) && !(await publicIndex()).has(file)) return { urls: [] };
  const result = { urls: [upstream + file, mirror + file] };
  const name = names?.[id];
  if (typeof name === 'string' && name) result.name = name;
  return result;
}
