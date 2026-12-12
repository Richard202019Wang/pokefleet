// Read only the bundled species and training tables. Discovery of a species or
// sprite is not evidence of release, ownership or evolution eligibility in GO.
const typeLabels = Object.fromEntries(
  'Grass Dark Fighting Flying Ground Ice Fairy Bug Poison Psychic Electric Normal Water Fire Rock Ghost Dragon Steel'
    .split(' ')
    .map((key, i) => [
      key,
      '草 恶 格斗 飞行 地面 冰 妖精 虫 毒 超能力 电 一般 水 火 岩石 幽灵 龙 钢'.split(' ')[i],
    ]),
);
const formLabels = {
  ...typeLabels,
  Normal: '普通',
  Alola: '阿罗拉',
  Alolan: '阿罗拉',
  Galarian: '伽勒尔',
  Galar: '伽勒尔',
  Hisuian: '洗翠',
  Hisui: '洗翠',
  Paldea: '帕底亚',
  Paldean: '帕底亚',
  Origin: '起源',
  Altered: '别种',
  Attack: '攻击',
  Defense: '防御',
  Speed: '速度',
  'Low Key': '低调',
  Amped: '高调',
  Hero: '百战勇者',
  'Crowned Sword': '剑之王',
  'Crowned Shield': '盾之王',
  'Single Strike': '一击流',
  'Rapid Strike': '连击流',
  'Dusk Mane': '黄昏之鬃',
  'Dawn Wings': '拂晓之翼',
  Incarnate: '化身',
  Therian: '灵兽',
  Male: '雄性',
  Female: '雌性',
  Sunny: '太阳',
  Rainy: '雨水',
  Snowy: '雪云',
  Spring: '春季',
  Summer: '夏季',
  Autumn: '秋季',
  Winter: '冬季',
  Red: '红色',
  Yellow: '黄色',
  Orange: '橙色',
  Blue: '蓝色',
  White: '白色',
  Black: '黑色',
};
const fold = (val) =>
  String(val)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[üǖǘǚǜ]/g, 'v')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\u3400-\u9fff♀♂]/gu, '');
const types = (raw) => (raw || []).map((t) => typeLabels[t] || t);

export function createDex(collection, training, index) {
  const names = new Map(collection.species.map((p) => [p.id, [p.zh, p.zhHant, p.en]]));
  const lookup = new Map(),
    byId = new Map();
  for (const [i, aliases] of index.keys.entries()) {
    const id = i + 1,
      p = training.pokemon[id];
    const main = index.names[id] || names.get(id);
    if (!main?.every(Boolean) || !p) throw Error('图鉴资料缺少 #' + id);
    const [zh, trad, en] = main;
    const forms = Object.entries(p.forms || {})
      .map(([key, form]) => ({
        id: Number(key),
        name: formLabels[form.name] || form.name || key,
        types: types(form.types || p.types),
        children: [],
      }))
      .sort((a, b) => Number(b.id === p.default_form_id) - Number(a.id === p.default_form_id) || a.id - b.id);
    const mon = {
      id,
      zh,
      trad,
      en,
      main: main.map(fold),
      aliases: aliases.split(' ').map(fold).filter(Boolean),
      types: types(p.forms?.[p.default_form_id]?.types || p.types),
      forms,
      defaultForm: p.default_form_id,
      parents: [],
      children: [],
    };
    byId.set(id, mon);
    for (const key of new Set([...mon.main, ...mon.aliases])) {
      if (!lookup.has(key)) lookup.set(key, []);
      lookup.get(key).push(mon);
    }
  }
  for (const mon of byId.values()) {
    const p = training.pokemon[mon.id];
    const branches = training.branches[mon.id] || [];
    for (const form of mon.forms) {
      const targets = [
        ...(p.forms[form.id].evolutions || []).map((r) => r.pokemon),
        ...branches.filter((r) => r.source_form === form.id).map((r) => r.target_dex_id),
      ];
      form.children = [...new Set(targets.map(Number))].filter((id) => byId.has(id) && id !== mon.id);
    }
    const ids = new Set(
      [
        ...(p.evolutions || []).map((r) => r.pokemon),
        ...mon.forms.flatMap((f) => f.children),
        ...branches.map((r) => r.target_dex_id),
      ].map(Number),
    );
    for (const id of ids) {
      const target = byId.get(id);
      if (target && target !== mon) {
        mon.children.push(id);
        target.parents.push(mon.id);
      }
    }
  }
  function search(raw, exact = false) {
    const s = String(raw).trim().normalize('NFKC');
    if (/^#?\d+$/.test(s)) return [byId.get(Number(s.replace('#', '')))].filter(Boolean);
    if (/^[#\d+\-]/.test(s)) return [];
    const term = fold(s);
    if (!term || /^\d+$/.test(term)) return [];
    const full = lookup.get(term) || [];
    const main = full.filter((m) => m.main.includes(term));
    if (exact) return main.length ? main : full;
    const hits = new Set([...main, ...full]);
    for (const test of [
      (m) => m.main.some((x) => x.startsWith(term)),
      (m) => m.main.some((x) => x.includes(term)),
      (m) => term.length > 1 && m.aliases.some((x) => x.startsWith(term)),
    ])
      for (const mon of byId.values()) if (!hits.has(mon) && test(mon)) hits.add(mon);
    return [...hits];
  }
  return { byId, search };
}

export function splitInput(raw) {
  return raw
    .trim()
    .split(/[，,、;；\t\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function batchMatches(tokens, dex) {
  return tokens.map((input) => {
    const matches = dex.search(input, true);
    return {
      input,
      mon: matches.length === 1 ? matches[0] : null,
      error: matches.length > 1 ? '有重名，请输入全名' : '未匹配',
    };
  });
}
export function addRecent(ids, id) {
  return [id, ...ids.filter((n) => n !== id)].slice(0, 10);
}
