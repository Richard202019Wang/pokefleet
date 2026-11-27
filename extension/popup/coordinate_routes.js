import { askName } from './dialogs.js';

const catalogKey = 'pokefleet_coordinate_routes_v1';
const ukRoute = { id: 'builtin-uk', name: '英国 26 站', text: `51.5569,-0.6817
51.0411,-1.5352
51.0492,-0.1952
51.2588,-0.3741
51.0928,0.4082
52.0221,-1.0080
52.2365,0.2440
52.6849,-2.6671
52.9431,-0.6176
52.7997,-1.4558
53.2709,-1.0518
52.2718,-2.0832
53.1830,-1.3196
52.1410,-0.0498
53.3828,-2.4001
54.1095,-1.5818
53.3382,-2.0544
54.5516,-5.6018
52.9377,-3.0917
50.7913,-3.4575
50.8110,-2.0316
51.4156,-2.1170
51.1051,-2.3179
51.5617,-3.0279
50.2171,-5.0337
51.4405,-2.7116` };

export function parseCoordPoints(text) {
  const points = [], bad = [];
  for (const [index, raw] of String(text ?? '').split(/\r\n|\r|\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [latitude, longitude, ...label] = line.split(/[,，\t]/).map(part => part.trim());
    const lat = Number(latitude), lon = Number(longitude);
    if (!latitude || !longitude || !Number.isFinite(lat) || !Number.isFinite(lon)
        || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      bad.push(index + 1);
    } else {
      points.push({ lat, lon, name: label.join(', ').slice(0, 40) });
    }
  }
  return { points, bad };
}

export function coordinateInputError({ points, bad }) {
  if (bad.length) return '坐标第 ' + bad.slice(0, 6).join('、') + (bad.length > 6 ? ' 等' : '') + ' 行无效，请检查纬度和经度。';
  return points.length ? '' : '请先填入至少一个有效坐标。';
}

export function installCoordinateRoutes({ changed, notify }) {
  const get = id => document.getElementById('fleet-coord-' + id);
  const picker = get('picker'), source = get('route-id'), editor = get('points');
  const save = get('save'), remove = get('delete');
  const storage = chrome.storage.local;
  let routes = [], refreshVersion = 0;

  function selected() {
    return [ukRoute, ...routes].find(route => route.id === source.value);
  }

  function syncSelection() {
    const route = selected();
    const edited = route && route.text !== editor.value;
    picker.options[0].textContent = edited ? '当前任务坐标（已修改）' : '当前任务坐标';
    picker.value = route && !edited ? route.id : '';
    remove.hidden = !route || route === ukRoute || edited;
  }

  function showCatalog(items) {
    routes = items;
    const group = document.createElement('optgroup');
    group.label = '我的路线';
    for (const route of routes) group.append(new Option(route.name, route.id));
    const builtin = document.createElement('optgroup');
    builtin.label = '内置路线';
    builtin.append(new Option(ukRoute.name, ukRoute.id));
    picker.replaceChildren(new Option('当前任务坐标', ''), ...(routes.length ? [group] : []), builtin);
    syncSelection();
  }

  async function read() {
    const value = (await storage.get(catalogKey))[catalogKey];
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some(row => !row || typeof row.id !== 'string'
        || typeof row.name !== 'string' || typeof row.text !== 'string')) throw Error('已保存的路线无法读取');
    return value;
  }

  async function refresh() {
    const version = ++refreshVersion;
    try {
      const items = await read();
      if (version === refreshVersion) showCatalog(items);
    } catch (error) { notify('读取路线失败：' + error.message); }
  }

  // Read inside the lock so two windows editing different routes keep both changes.
  async function editCatalog(update) {
    const write = async () => {
      const items = await read();
      const next = update(items);
      await storage.set({ [catalogKey]: next });
      ++refreshVersion;
      showCatalog(next);
    };
    if (navigator.locks) await navigator.locks.request(catalogKey, write);
    else await write();
  }

  picker.addEventListener('change', () => {
    const route = [ukRoute, ...routes].find(row => row.id === picker.value);
    if (route && route.text !== editor.value && editor.value.trim() &&
        ![ukRoute, ...routes].some(row => row.text === editor.value) &&
        !window.confirm('当前坐标尚未存为路线。用所选路线替换本任务的坐标？')) {
      syncSelection();
      return;
    }
    source.value = route?.id ?? '';
    if (route) editor.value = route.text;
    changed();
    if (!route) editor.focus();
  });

  save.addEventListener('click', async () => {
    if (save.disabled) return;
    const text = editor.value;
    const error = coordinateInputError(parseCoordPoints(text));
    if (error) { notify(error); editor.focus(); return; }
    save.disabled = true;
    try {
      const previous = selected();
      const name = await askName('保存坐标路线', previous && previous !== ukRoute ? previous.name : '');
      if (!name) return;
      const existing = routes.find(row => row.name === name);
      if (existing && existing.text !== text && !window.confirm('用当前坐标更新「' + name + '」？')) return;
      const route = { id: existing?.id ?? crypto.randomUUID(), name, text };
      await editCatalog(items => {
        const latest = items.find(row => row.name === name);
        if (latest?.id !== existing?.id || latest?.text !== existing?.text) throw Error('该路线已在另一窗口更改，请重试');
        return existing ? items.map(row => row.id === existing.id ? route : row) : [...items, route];
      });
      if (editor.value === text) { source.value = route.id; changed(); }
      notify('已保存路线「' + name + '」', 'ok');
    } catch (error) { notify(error.message); void refresh(); }
    finally { save.disabled = false; }
  });

  remove.addEventListener('click', async () => {
    const route = selected();
    if (!route || route === ukRoute || !window.confirm('删除已保存的路线「' + route.name + '」？当前任务的坐标会保留。')) return;
    remove.disabled = true;
    try {
      await editCatalog(items => {
        const latest = items.find(row => row.id === route.id);
        if (latest && latest.text !== route.text) throw Error('该路线已在另一窗口更改，请重试');
        return items.filter(row => row.id !== route.id);
      });
      if (source.value === route.id) { source.value = ''; changed(); }
      notify('已删除路线，当前任务坐标已保留', 'ok');
    } catch (error) { notify(error.message); void refresh(); }
    finally { remove.disabled = false; }
  });

  showCatalog([]);
  void refresh();
  window.addEventListener('focus', refresh);
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === 'local' && catalogKey in changes) void refresh();
  });
  return { syncSelection };
}
