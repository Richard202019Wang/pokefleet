import {matchesSpeciesText} from './category-species-editor.js';
import {createPagination} from '../ui/pagination.js';

const sortIds = new Intl.Collator('en', {numeric:true});
const node = (tag, text) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  return n;
};
const button = (label, action) => {
  const b = node('button', label); b.type = 'button'; b.onclick = action; return b;
};
export const variantKey = (dex, bg) => dex + '/' + bg;
export function backgroundLabel(key) {
  if (key === 'none') return '无背景';
  if (key === 'unknown') return '有背景 · 编号未知';
  if (key === 'legacy') return '旧索引 · 编号待读取';
  return '背景 #' + key.slice(3);
}

// Aggregate only the matched individuals in this rule. The same account may own
// multiple backgrounds, but appears just once in any exact variant's owner list.
export function collectBackgrounds(variants, row, index, dex, total) {
  const counts = row.categoryBackgrounds?.[index]?.get(dex) ?? [['legacy', total]];
  for (const [background, count] of counts) {
    const key = variantKey(dex, background);
    const item = variants.get(key) ?? {key, dex, background, count: 0, owners: []};
    item.count += count;
    item.owners.push({id: row.id, count});
    variants.set(key, item);
  }
}

// The resolver shares its catalog requests across rows. A failed ID lookup
// must not outlive the resolver's retry period or a manual catalog refresh.
export function createBackgroundArtwork(resolve) {
  const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      observer.unobserve(entry.target); entry.target.loadThumbnail?.();
    }
  }) : null;
  const metadata = id => Promise.resolve().then(() => resolve(id)).catch(() => ({urls:[], unavailable:true}));
  function setImage(img, urls, unavailable) {
    let next = 0;
    const advance = () => {
      if (!img.isConnected) return;
      if (next < urls.length) img.src = urls[next++];
      else { img.onerror = null; img.remove(); unavailable(); }
    };
    img.referrerPolicy = 'no-referrer'; img.onerror = advance; advance();
  }
  function open(id, species, from) {
    const dialog = node('dialog'); dialog.className = 'vf-background-dialog';
    const head = node('div'), title = node('strong', species + ' · 背景 #' + id),
      close = button('关闭', () => dialog.close()), body = node('div'), status = node('p', '正在读取背景图…');
    dialog.setAttribute('aria-label', title.textContent);
    head.append(title, close); body.append(status); dialog.append(head, body);
    document.body.append(dialog);
    dialog.onclose = () => { dialog.remove(); if (from.isConnected) from.focus(); };
    dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
    dialog.showModal(); close.focus();
    async function load(){
      body.replaceChildren(status);status.textContent='正在读取背景图…';
      const data=await metadata(id);
      if (!dialog.isConnected) return;
      if (data.name) title.textContent += ' · ' + data.name;
      if (!data.urls?.length) {
        status.textContent = data.unavailable ? '背景目录暂不可用' : '素材目录暂未收录此编号';
        if(data.unavailable)body.append(button('重试此背景',load));
        return;
      }
      const img = node('img'); img.alt = species + ' · 背景 #' + id;
      img.onload = () => status.remove(); body.append(img);
      setImage(img, data.urls, () => { status.textContent = '此编号的图片下载失败';body.append(button('重试此图',load)); });
    }
    void load();
  }
  return {
    reset() { observer?.disconnect(); },
    refresh(host) {
      for (const b of host.querySelectorAll('.vf-background-preview')) {
        b.resetThumbnail();
        if (observer) { observer.unobserve(b); observer.observe(b); }
      }
    },
    release(host) { if (observer) for (const b of host.querySelectorAll('.vf-background-preview')) observer.unobserve(b); },
    thumbnail(id, species) {
      const b = button('看图', () => open(id, species, b));
      b.className = 'vf-background-preview';
      b.setAttribute('aria-label', '查看' + species + '背景 #' + id + ' 大图');
      let revision = 0;
      b.resetThumbnail = () => { revision++; b.textContent='看图'; b.disabled=false; b.title=''; };
      b.loadThumbnail = async () => {
        const current = ++revision;
        const data = await metadata(id);
        if (!b.isConnected || current !== revision) return;
        if (data.name) b.title = data.name;
        if (!data.urls?.length) {
          b.textContent = data.unavailable ? '目录未连接' : '暂未收录';
          b.disabled = !data.unavailable;
          b.title = data.unavailable ? '可点「刷新图片素材」后重试' : '当前目录没有此编号的背景图';
          return;
        }
        const img = node('img'); img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
        b.replaceChildren(img); setImage(img, data.urls, () => { b.textContent='加载失败'; b.title='点击重试大图'; });
      };
      observer?.observe(b); return b;
    }
  };
}

export function createBackgroundList({variants, view, speciesName, selected, select, openOwners, active, artwork, fill, saveVariants, capture}) {
  const host = node('div'); host.className = 'vf-background-list';
  const items = [...variants.values()].sort((a,b) => b.count-a.count || a.dex-b.dex ||
    sortIds.compare(a.background,b.background));
  if (!items.length) return host;
  const bar = node('div'), list = node('div'), foot = node('div'), batch = node('div');
  bar.className = 'vf-background-bar'; list.className = 'vf-background-rows'; batch.className = 'vf-background-batch';
  const search = node('input'); search.type = 'search'; search.value = view.query;
  search.placeholder = '搜索物种或背景编号'; search.setAttribute('aria-label',search.placeholder);
  const more = button('', () => { view.expanded = !view.expanded; view.page = 1; view.query = ''; search.value = ''; draw(); });
  if (items.length > 3) bar.append(more,search);
  const add = button('', () => select(unselectedIds())), clear = button('清空背景勾选', () => { view.checked.clear(); draw(); });
  const selection = node('span'); batch.append(selection,add,clear);
  const saveRule=button('用勾选的背景编号筛选本类',()=>saveVariants(chosen()));
  if(saveVariants)batch.append(saveRule);
  function chosen() { return items.filter(s => view.checked.has(s.key)); }
  function unselectedIds() {
    const ids = new Set();
    for (const v of chosen()) for (const o of v.owners) if (!selected.has(o.id)) ids.add(o.id);
    return [...ids];
  }
  function updateBatch() {
    const checked=chosen(),size=checked.length,n=unselectedIds().length;
    saveRule.disabled=!size||checked.some(v=>!v.background.startsWith('id:'));
    batch.hidden = !size; selection.textContent = '已勾 ' + size + ' 组';
    add.textContent = '选中勾选分组的账号（新增 ' + n + ' 个）'; add.disabled = !n;
  }
  function draw() {
    artwork.release(list); list.replaceChildren(); foot.replaceChildren();
    const q = view.query.trim().toLowerCase(), matches = q ? items.filter(v =>
      backgroundLabel(v.background).toLowerCase().includes(q) || matchesSpeciesText(v.dex,speciesName(v.dex),q.replace(/^#/,''))) : items;
    const limit = view.expanded ? 18 : 3, pages = Math.max(1, Math.ceil(matches.length / limit));
    view.page = Math.min(view.page, pages);
    search.hidden = !view.expanded;
    more.textContent = view.expanded ? '收起背景分组' : '查看全部 '+items.length+' 组';
    more.setAttribute('aria-expanded', String(view.expanded));
    for (const item of matches.slice((view.page-1)*limit,view.page*limit)) {
      const label = speciesName(item.dex), bg = backgroundLabel(item.background), row = node('div');
      row.className = 'vf-background-row'; row.dataset.dex = item.dex; row.dataset.background = item.background;
      const pick = node('input'); pick.type = 'checkbox'; pick.checked = view.checked.has(item.key);
      pick.setAttribute('aria-label','勾选'+label+' · '+bg);
      pick.onchange = () => { if (pick.checked) view.checked.add(item.key); else view.checked.delete(item.key); updateBatch(); };
      const inspect = button('', () => openOwners(item)); inspect.className = 'vf-background-inspect';
      inspect.setAttribute('aria-expanded',String(active === item.key));
      inspect.setAttribute('aria-label', '查看'+label+' · '+bg+'的账号');
      const copy = node('span'); copy.append(node('strong',label), node('span',bg));
      inspect.append(copy, node('small',item.owners.length+' 个号 · '+item.count+' 只'));
      const extra = node('div'); extra.className = 'vf-background-row-actions';
      if (item.background.startsWith('id:')) extra.append(artwork.thumbnail(item.background.slice(3),label));
      if(capture&&['unknown','legacy'].includes(item.background))extra.append(button('补采这些账号',()=>capture(item.owners.map(o=>o.id))));
      const ids = item.owners.filter(o=>!selected.has(o.id)).map(o=>o.id);
      const quick = button(ids.length ? '选中本组账号' : '本组已选', () => select(ids)); quick.disabled = !ids.length;
      quick.setAttribute('aria-label','选中'+label+' · '+bg+'的账号'); extra.append(quick);
      row.append(pick, inspect, extra); list.append(row);
    }
    if (!matches.length) list.append(node('small','没有匹配的背景分组'));
    if (view.expanded && pages > 1) foot.append(createPagination({page:view.page,pages,total:matches.length,onPage:n=>{view.page=n;draw();}}));
    if (fill && matches.some(v=>v.background==='legacy')) {
      const backfill = button(view.filling ? '正在读取本地快照…' : '从本地快照补齐编号', async () => {
        if (view.filling) return;
        view.filling = true; view.fillMessage = ''; backfill.disabled = true; backfill.textContent = '正在读取本地快照…';
        const ids = new Set(matches.filter(v=>v.background==='legacy').flatMap(v=>v.owners.map(o=>o.id)));
        try {
          const {updated,unavailable} = await fill([...ids]);
          view.fillMessage = '已从本地补齐 '+updated+' 个号' + (unavailable ? ' · '+unavailable+' 个号需刷新仓库快照' : '');
        } catch { view.fillMessage = '读取本地快照失败，可重新补齐'; }
        finally { view.filling = false; view.refreshFill?.(); }
      });
      backfill.disabled = !!view.filling; foot.append(backfill);
    }
    if (view.fillMessage) { const status = node('small',view.fillMessage); status.setAttribute('role','status'); foot.append(status); }
    updateBatch();
  }
  search.oninput=()=>{view.query=search.value;view.page=1;draw();};
  view.refreshFill = () => { if (host.isConnected) draw(); };
  host.append(bar,foot,list,batch); draw(); return host;
}
