import {installItemFinder} from './item-finder.js';
import {inventoryStatusText} from '../ui/inventory-status.js';
import {readSpeciesReport,renderSpeciesReport,formSuggestions} from './species-account-report.js';
import {createResourceTable} from './account-resources.js';
import {createHealthUI} from './health-rotation.js';
import {restorePreview,confirmRestore} from '../lib/restore_preview.js';
import {cidListsButton} from '../ui/cid-lists.js';
import '../ui/search-input.js';
import {warehouseAccountIndex,warehouseAccountMatcher} from './warehouse-account-search.js';
import {accountSearchKey,withDirectoryNames} from '../lib/account_search.js';
import {installCaptureProgress} from './capture-progress.js';
import {activeDirectory} from './value-groups.js';
import {installInventoryViewState} from './view-state.js';
import {createRosterCenter} from '../ui/roster_center.js';
import {createShopPurchaseUI} from './shop-purchase.js';
import {createTrainingUI} from './training.js';
import { createPagination } from "../ui/pagination.js";
import {installFinderControls,snapshotText} from './filter-tags.js';
import { parseFinderQuery, parseDexList } from '../lib/inventory_search.js';
import { installSavedSearches } from './saved-searches.js';
import { itemRows, itemCategories, bagUsage, loadItemArt } from './items.js';
import { installCollection } from './collection.js';
import { installCapacity } from './capacity.js';
import { capacityHealth, capacitySettings, CAPACITY_SETTINGS_KEY } from '../lib/inventory_capacity.js';
import {
  getMetaValues, getAccounts, getAccountsWithRevision, getAccountRevision, getAccountSnapshot, getAccountPokemonPage, searchPokemonPage, inventoryStats, clearInventoryIndex, INVENTORY_CLEAR_KEY,
  setBackupDirectory, getBackupDirectory, backupAll, restoreFromDirectory, replaceAccountSnapshot,
} from '../lib/inventory_db.js';
import { effectiveAccountHealth, isPerfectPokemon, formatIv, hasCostume } from '../lib/inventory_normalize.js';
import { artworkCandidates, artworkStatus, loadLocationCardAssets, resolveLocationCard, locationCardUrls } from './assets.js';
import { updateCardPreviewCatalog } from './location-card-preview.js';
import { exportInventoryArchive, restoreInventoryArchive } from '../lib/inventory_archive.js';
import { resolveFinderAccounts } from '../lib/finder_scope.js';
import { desktopRestoreDirectory, desktopArchiveWriter } from '../lib/desktop_files.js';

const $ = (id) => document.getElementById(id);
const PAGE_SIZE = 60;
// Main scrolls independently in Electron; the extension scrolls the document.
const warehouseNav=document.querySelector('main > nav');
const warehouseHeader=document.querySelector('body > .topbar');
const syncNavOffsets=()=>{
  const header=globalThis.pfDesktop?0:warehouseHeader.offsetHeight;
  document.documentElement.style.setProperty('--warehouse-header-height',header+'px');
  document.documentElement.style.setProperty('--warehouse-nav-height',warehouseNav.offsetHeight+'px');
};
const warehouseSizing=new ResizeObserver(syncNavOffsets);
warehouseSizing.observe(warehouseNav);
warehouseSizing.observe(warehouseHeader);
syncNavOffsets();
let accountPage = 1, exclusionPage = 1, inclusionPage = 1;
let accounts = [];
let directoryIds=null, activeIds=null,showHistory=false;
const selectedCapture=new Set();
const historical=id=>directoryIds!==null&&!directoryIds.has(String(id));
function syncCaptureSelection(){
  for(const b of document.querySelectorAll('[data-recapture]')){b.disabled=!selectedCapture.size;b.textContent='补采所选账号（'+selectedCapture.size+'）';}
  for(const b of document.querySelectorAll('[data-clear-recapture]'))b.hidden=!selectedCapture.size;
  for(const c of document.querySelectorAll('[data-capture-cid]'))c.checked=selectedCapture.has(c.dataset.captureCid);
}
function captureChoice(id){
  const label=document.createElement('label'),input=document.createElement('input');
  id=String(id);label.className='warehouse-capture-pick';input.type='checkbox';input.dataset.captureCid=id;input.checked=selectedCapture.has(id);
  input.setAttribute('aria-label','选择补采 · CID '+id);
  label.append(input,' 选择补采');label.onclick=e=>e.stopPropagation();label.onkeydown=e=>e.stopPropagation();
  input.onchange=()=>{if(input.checked)selectedCapture.add(id);else selectedCapture.delete(id);syncCaptureSelection();};
  return label;
}
function ageOfSnapshot(at){
  if(!at)return '采集时间未知';
  const mins=Math.max(0,Math.floor((Date.now()-at)/60000));
  return (mins<1?'刚刚':mins<60?mins+' 分钟前':mins<1440?Math.floor(mins/60)+' 小时前':Math.floor(mins/1440)+' 天前')+'采集';
}
let snapshotRows=[], accountLookup=[], directorySize=0;
let renderCapacity = () => {};
let collectionView = null;
let pendingRevision = 0, appliedRevision = 0, lastCheckedRevision = null, displayLoadSerial = 0;
let pollWork = null, displayWork = null;
function markPendingUpdate(){pendingRevision++;updatePendingButton();}
function updatePendingButton(){
 const text=pendingRevision>appliedRevision?'有新数据 · 更新显示':'更新显示';
 for(const id of ['apply-inventory-updates','apply-account-updates']){const button=$(id);if(button.textContent!==text)button.textContent=text;button.classList.toggle('has-pending-update',pendingRevision>appliedRevision);}
}

let thresholds = capacitySettings(), thresholdEdited = false, thresholdSave = Promise.resolve();
function setThresholds(patch) {
  thresholds = capacitySettings({ ...thresholds, ...patch }); thresholdEdited = true;
  for (const kind of ['pokemon', 'item']) $('health-' + kind + '-threshold').value = thresholds[kind];
  const saved = { ...thresholds };
  thresholdSave = thresholdSave.catch(() => {}).then(() => chrome.storage.local.set({ [CAPACITY_SETTINGS_KEY]: saved }));
  thresholdSave.catch(error => { $('health-threshold-message').textContent = '保存失败：' + error.message; });
  renderAccounts(); renderCapacity();
  $('health-count').textContent = accounts.filter(a => effectiveAccountHealth(a, thresholds) === 'healthy').length.toLocaleString();
}
let locationAssets = [];
let excludedCredentialIds = [];
const EXCLUDE_KEY = 'pokefleet_inventory_excluded_accounts_v1';
const INCLUDE_KEY = 'pokefleet_inventory_included_accounts_v1';
let includedCredentialIds = [], includeEnabled = false;
let includeSave = Promise.resolve(), finderScopeReady = Promise.resolve();
let excludeSave = Promise.resolve();
let finderPage = 1;
let inventoryViewState=null;
let finderPages = 1;
let finderSearchSequence = 0, finderScopeDirty = false;
let accountDialogId = null;
let accountTab = 'pokemon', itemPage = 1, itemQuery = '', itemCategory = 'all';
let disposeItemArt = () => {};
let itemSnapshot = null;
let accountDialogPage = 1;
let accountFilterControls = null;
let accountSearchSequence = 0;
let detailSequence = 0;

function send(message) {
  return new Promise((resolve) => chrome.runtime.sendMessage(message, (response) => {
    if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
    else resolve(response ?? { ok: false, error: '后台无响应' });
  }));
}

function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  setTimeout(() => $('toast').classList.remove('show'), 3200);
}

const teamLabel = (team) => ({ 1: '蓝队', 2: '红队', 3: '黄队' }[Number(team)] ?? '队伍未知');
const shortTimestamp=new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'short'});
const timeLabel = at => at && Number.isFinite(new Date(at).getTime()) ? shortTimestamp.format(new Date(at)) : '从未更新';
const usage = (current, max) => current != null && current !== '' && Number.isFinite(Number(current)) && Number(max) > 0
  ? Math.round((Number(current) / Number(max)) * 100) : null;
const healthLabel = (health) => ({
  healthy: '正常', 'near-full': '接近满仓', full: '已满仓', overflow: '已超容量',
  warned: '收到警告', suspended: '账号暂停', banned: '账号封禁',
}[health] ?? health);

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function chip(text, extra = '') { return node('span', `chip ${extra}`.trim(), text); }

function locationCardArt(row) {
  return resolveLocationCard(row, locationAssets);
}

function applyArtwork(img, row, fallback) {
  const candidates = artworkCandidates(row);
  const urls = candidates.map((c) => c.url);
  const note = node('small', 'art-note');
  note.hidden = true;
  img.parentElement.append(note);
  const annotate = () => {
    const missing = candidates[index]?.missing ?? [];
    note.hidden = !missing.length;
    note.textContent = missing.length ? '近似图片' : '';
    img.title = missing.length ? `${missing.join('、')}素材未完整匹配，显示可用的近似图片` : '已匹配对应素材';
    note.title = img.title;
  };
  let index = 0;
  const fail = () => {
    index += 1;
    if (index < urls.length) {
      annotate();
      img.src = urls[index];
      return;
    }
    img.remove();
    note.hidden = true;
    fallback.hidden = false;
  };
  if (!urls.length) {
    img.remove();
    fallback.hidden = false;
    return;
  }
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error', fail);
  annotate();
  img.src = urls[0];
}

function applyBackdrop(container, row, missingLabel = null, canRetry=false) {
  const urls = locationCardUrls(row, locationAssets);
  if (!urls.length) return;
  let index = 0;
  const image = node('img', 'card-backdrop');
  image.alt = ''; image.loading = 'lazy'; image.referrerPolicy = 'no-referrer';
  image.addEventListener('error', () => {
    if (++index < urls.length) image.src = urls[index];
    else { image.remove();
      if(canRetry){const retry=node('button','ghost','背景图片下载失败 · 重试此图');retry.type='button';
        retry.onclick=()=>{retry.remove();applyBackdrop(container,row,null,true);};container.append(retry);}
      if (missingLabel) { missingLabel.textContent += ' · 图片加载失败'; missingLabel.title = '素材已收录，但本次网络未能加载；可点击刷新图片素材重试'; } }
  });
  image.src = urls[0]; container.prepend(image);
}

function pvpText(label, pvp, row) {
  const target = pvp.speciesId && (pvp.speciesId !== row.speciesId || pvp.form && String(pvp.form) !== String(row.form))
    ? ` → #${pvp.speciesId}${pvp.form ? ' / 形态 ' + pvp.form : ''}` : '';
  return `${label} #${pvp.rank}${target}`;
}

function knownBagCount({itemCountReliable, itemCount}) {
  return itemCountReliable === true && itemCount != null && itemCount !== ''
    && Number.isFinite(Number(itemCount)) && Number(itemCount) >= 0;
}

function accountCard(account, ordinal) {
  const card = node('article', 'account-card');
  card.dataset.pfCid=account.credentialId;
  const avatar = node('div', `avatar team-${account.team || 0}`);
  const emblem = node('span', 'fleet-emblem');
  // Static decorative crest; no account text is inserted as HTML.
  emblem.innerHTML = '<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M32 4 55 14v18c0 13-12 22-23 29C21 54 9 45 9 32V14Z" fill="none" stroke="currentColor" stroke-width="2" opacity=".5"/><path d="m15 26 9 4-4 9 12-5 12 5-4-9 9-4-17-8Z" fill="currentColor" opacity=".18"/><circle cx="32" cy="30" r="13" fill="none" stroke="currentColor" stroke-width="2.5"/><path d="M19 30h8m10 0h8" stroke="currentColor" stroke-width="2.5"/><circle cx="32" cy="30" r="5" fill="currentColor"/><path d="m29 9 3-4 3 4-3 4Z" fill="currentColor"/></svg>';
  const tag = String(account.gameAccount || account.label || account.credentialId).match(/\d+$/)?.[0]?.slice(-4) ?? String(account.credentialId).slice(-4);
  if(globalThis.pfDesktopArtwork)avatar.append(globalThis.pfDesktopArtwork.avatar(account.credentialId,'warehouse-avatar'));
  else avatar.append(emblem, node('span', 'avatar-code', tag));
  avatar.title = `${teamLabel(account.team)} · CID ${account.credentialId}`;
  const body = node('div','warehouse-card-body');
  const head = node('div', 'card-head');
  head.append(node('h3', '', account.label || account.gameAccount || `账号 ${account.credentialId}`), node('span', 'cid', [ordinal && '#'+ordinal,'CID '+account.credentialId].filter(Boolean).join(' · ')));
  body.append(head);
  const health = effectiveAccountHealth(account, thresholds);
  const status = node('div', `health ${health}`, healthLabel(health));
  status.append(node('span', 'muted', ` · ${account.accountStatus || '快照'} · ${account.playerName || '未知训练师名'}`));
  body.append(status);
  body.append(node('div', 'player', account.gameAccount || '未记录游戏账号'));
  const meta = node('div', 'meta');
  meta.append(chip(teamLabel(account.team)), chip(`彩糖 ${account.itemWarning ? "待确认" : account.rareCandy ?? "待采集"}`), chip(`XL ${account.itemWarning ? "待确认" : account.rareCandyXl ?? "待采集"}`));
  body.append(meta);
  const cap = capacityHealth(account);
  const {pokemonPercent:pokePct,itemPercent:itemPct} = cap;
  const itemKnown = knownBagCount(account);
  const storage = node('div', 'storage');
  const poke = node('strong', pokePct != null && pokePct >= thresholds.pokemon ? 'full' : '', `精灵 ${account.pokemonCount ?? '?'} / ${account.maxPokemonStorage ?? '?'}`);
  const item = node('strong', itemPct != null && itemPct >= thresholds.item ? 'full' : '',
    `道具 ${itemKnown ? account.itemCount : '?'} / ${account.maxItemStorage ?? '?'}`);
  if (!itemKnown) item.title = 'LPM 本次没有返回真实道具背包占用量；不会把其他 Inventory 资源相加猜测';
  const stockTime=node('div', 'muted', `${account.pokemonIndexed ?? 0} 只已索引 · ${timeLabel(account.capturedAt)}`);
  storage.append(poke, document.createTextNode(' · '), item, stockTime);
  if (globalThis.pfDesktop) {
    for(const [label,pct,threshold] of [['精灵容量',pokePct,thresholds.pokemon],['道具容量',itemPct,thresholds.item]]) {
      const meter=node('div','capacity-meter');meter.dataset.full=String(pct!=null&&pct>=threshold);
      const bar=document.createElement('progress');bar.max=100;bar.setAttribute('aria-label',label);
      if(pct!=null)bar.value=Math.max(0,Math.min(100,pct));else bar.value=0;
      meter.append(node('span',null,`${label} · ${pct!=null?Math.round(pct)+'%':'待采集'}`),bar);storage.append(meter);
    }
  }
  const bagAt=account.itemsUpdatedAt??account.capturedAt;
  if(bagAt!==account.capturedAt||account.itemWarning||account.stockWarning){
    stockTime.textContent=`精灵 · ${timeLabel(account.capturedAt)} · 已索引 ${account.pokemonIndexed??0} 只`;
    storage.append(node('div','muted',`道具 · ${timeLabel(bagAt)}`));
  }
  if(account.stockWarning)storage.append(node('div','muted',account.stockWarning+' · '+(account.capturedAt?'保留上次精灵快照':'尚无完整精灵快照')));
  if(account.itemWarning)storage.append(node('div','muted','道具待确认：'+account.itemWarning));
  body.append(storage);
  if (cap.pokemonFull || cap.itemFull) body.append(node('div', 'capacity-account-warning', [cap.pokemonFull ? '精灵仓库已满' : '', cap.itemFull ? '道具背包已满' : ''].filter(Boolean).join(' · ')));
  card.append(avatar,body,accountActions(account.credentialId,account));
  card.addEventListener('click', () => showAccount(account.credentialId, 1));
  return card;
}

// Cards and rows use the same capture selection, account dialog and historical guard.
function accountActions(id, account) {
  const bar=node('div','warehouse-card-actions');
  bar.append(historical(id)?chip('仅历史快照'):captureChoice(id));
  if (!account) return bar;
  const inspect=node('button','inspect-account-bag','查看背包');
  inspect.type='button';
  inspect.setAttribute('aria-label','查看背包 · '+(account.label||account.gameAccount||id));
  inspect.onclick=event=>{event.stopPropagation();void showAccount(id,1);};
  const missing=node('button','collection-account-open','查看缺口');
  missing.type='button';
  missing.setAttribute('aria-label','查看这个账号缺什么');
  missing.onclick=event=>{event.stopPropagation();void collectionView?.openAccount(id);};
  bar.append(inspect,missing);
  return bar;
}

function accountTableRow({id, ordinal, label, username, snapshot:a}) {
  const tr=node('tr'), who=node('th'), state=node('td'), capacity=node('td'), actions=node('td');
  tr.dataset.pfCid=id;
  who.scope='row';
  who.append(node('strong','',label||a?.label||username||a?.gameAccount||'账号 '+id),
    node('small','muted',[username||a?.gameAccount,ordinal&&'#'+ordinal,'CID '+id].filter(Boolean).join(' · ')));
  actions.append(accountActions(id,a));
  if(a){
    const health=effectiveAccountHealth(a,thresholds),cap=capacityHealth(a);
    state.append(node('strong','health '+health,healthLabel(health)),node('small','muted',
      a.itemWarning?'彩糖待确认':('彩糖 '+(a.rareCandy??'—')+' · XL '+(a.rareCandyXl??'—'))));
    const meter=(name,used,max,pct,limit,warning,time)=>{
      const row=node('div',pct!=null&&pct>=limit?'capacity-high':'',name+' '+(used??'—')+' / '+(max??'—'));
      row.title=name+' · '+timeLabel(time)+(warning?' · '+warning:'');
      if(warning)row.append(node('span','capacity-high','待确认'));
      capacity.append(row);
    };
    meter('精灵',a.pokemonCount,a.maxPokemonStorage,cap.pokemonPercent,thresholds.pokemon,a.stockWarning,a.capturedAt);
    meter('道具',knownBagCount(a)?a.itemCount:null,a.maxItemStorage,cap.itemPercent,thresholds.item,a.itemWarning,a.itemsUpdatedAt??a.capturedAt);
  } else {
    state.textContent='尚无仓库快照';
    capacity.textContent='—';
  }
  tr.append(who,state,capacity,actions);
  return tr;
}

const layoutKey='pokefleet_warehouse_layout_v1';
const layout=$('warehouse-layout'),table=$('account-table'),tableBody=table.tBodies[0];
let compactAccounts=false;
try { compactAccounts=localStorage.getItem(layoutKey)==='table'; } catch {}
for(const b of layout.querySelectorAll('[data-layout]')){
  b.onclick=()=>{
    compactAccounts=b.dataset.layout==='table';
    try { localStorage.setItem(layoutKey,b.dataset.layout); } catch { toast('显示方式仅在本次窗口生效'); }
    renderAccounts();
  };
}

const healthPager = createPagination({label: '仓库账号分页', onPage: page => {
  accountPage = page;
  renderAccounts();
  $('account-result').scrollIntoView({block:'nearest'});
}});
$('health-pages').append(healthPager);
const exclusionPager = createPagination({label: '排除账号分页', onPage: page => {
  exclusionPage = page;
  renderExclusions();
  $('exclude-list').scrollTop = 0;
}});
$('exclude-list').after(exclusionPager);
const inclusionPager=createPagination({label:'指定账号分页',onPage:page=>{
  inclusionPage=page;
  renderInclusions();
  $('include-list').scrollTop=0;
}});
$('include-list').after(inclusionPager);
let accountResultCache;
function accountResults(query,health,capacity) {
  const cache=accountResultCache;
  if(cache && cache.index===accountLookup && cache.thresholds===thresholds &&
      cache.query===query && cache.health===health && cache.capacity===capacity) return cache;
  const matches=warehouseAccountMatcher(query,directorySize);
  let missing=0;
  const rows = accountLookup.filter(row => {
    if (!showHistory && historical(row.id)) return false;
    if (matches && !matches(row)) return false;
    const account=row.snapshot;
    if (!account) {
      if (!matches) return false;
      missing++;
      return !health && !capacity;
    }
    const state = effectiveAccountHealth(account, thresholds);
    if (health === 'unhealthy' ? !['near-full', 'full', 'overflow'].includes(state) : health && state !== health) return false;
    if (capacity === 'pokemon-limit' && !capacityHealth(account).pokemonFull) return false;
    if (capacity === 'item-limit' && !capacityHealth(account).itemFull) return false;
    if (capacity === 'pokemon-full' && !(capacityHealth(account).pokemonPercent >= thresholds.pokemon)) return false;
    if (capacity === 'item-full' && !(account.itemCountReliable === true
      && capacityHealth(account).itemPercent >= thresholds.item)) return false;
    return true;
  });
  accountResultCache={index:accountLookup,thresholds,query,health,capacity,rows,missing,matches};
  return accountResultCache;
}
const currentWarehouseRows=()=>accountResults($('account-query').value,$('health-filter').value,$('capacity-filter').value).rows;
$('account-actions').append(cidListsButton({label:'保存筛选账号为名单',getIds:()=>currentWarehouseRows().map(row=>row.id)}));
let finderMatchedIds=[];
$('finder-result').after(cidListsButton({label:'保存匹配精灵的账号',getIds:()=>finderMatchedIds}));
const resourcePanel=$('account-resources'), resourceButton=$('toggle-account-resources');
const resourceTable=createResourceTable({body:resourcePanel.querySelector('tbody'),loadRecords:getMetaValues,accountAction:id=>historical(id)?chip('仅历史快照'):captureChoice(id)});
let resourceRender=0;
resourceButton.onclick=()=>{
  resourcePanel.hidden=!resourcePanel.hidden;
  resourceButton.setAttribute('aria-expanded',String(!resourcePanel.hidden));
  resourceButton.textContent=resourcePanel.hidden?'星尘与经验':'返回容量视图';
  $('resource-sort-label').hidden=resourcePanel.hidden;
  accountPage=1;renderAccounts();
};
$('resource-sort').onchange=()=>{accountPage=1;renderAccounts();};
function renderAccounts() {
  if ($('view-accounts').hidden) return;
  const health=$('health-filter').value, capacity=$('capacity-filter').value;
  const {rows,missing,matches}=accountResults($('account-query').value,health,capacity);
  $('account-result').textContent = rows.length+' 个匹配'+(missing?' · '+missing+' 个尚无仓库快照'+(health||capacity?'，未计入状态或容量筛选':''):'')+
    (matches && !rows.length ? (health||capacity?' · 可清除状态或容量筛选再查':' · 请核对名称、序号或 CID') : '')+
    (directoryIds===null?' · 账号目录尚未核实':'')+
    (matches && !directorySize?' · 当前仅查本地快照，轮换序号需载入 LPM 账号目录':'');
  const list = $('account-list');
  layout.hidden=!resourcePanel.hidden;
  list.hidden=!resourcePanel.hidden||compactAccounts;
  table.hidden=!resourcePanel.hidden||!compactAccounts||!rows.length;
  for(const b of layout.querySelectorAll('[data-layout]')){
    b.setAttribute('aria-pressed',String(b.dataset.layout===(compactAccounts?'table':'cards')));
  }
  tableBody.replaceChildren();
  list.textContent = '';
  const frag = document.createDocumentFragment();
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  accountPage = Math.min(accountPage, pages);
  $('health-pages').hidden = pages === 1;
  healthPager.update({page: accountPage, pages, total: rows.length});
  const start = (accountPage - 1) * PAGE_SIZE;
  const request=++resourceRender;
  if (!resourcePanel.hidden) {
    resourcePanel.querySelector('tbody').replaceChildren();
    $('resource-status').textContent='正在读取本地统计…';
    void resourceTable.page(rows,$('resource-sort').value,start,PAGE_SIZE).then(()=>{
      if(request===resourceRender)$('resource-status').textContent=rows.length?'':'没有匹配的账号';
    }).catch(e=>{if(request===resourceRender)$('resource-status').textContent='读取本地统计失败：'+e.message;});
    return;
  }
  resourceTable.cancel();
  for (const row of rows.slice(start,start+PAGE_SIZE)) {
    if (compactAccounts) frag.append(accountTableRow(row));
    else if (row.snapshot) frag.append(accountCard(row.snapshot,row.ordinal));
    else {
      const card=node('article','account-card warehouse-missing-account');
      card.dataset.pfCid=row.id;
      if(globalThis.pfDesktopArtwork)card.append(globalThis.pfDesktopArtwork.avatar(row.id,'warehouse-avatar'));
      card.append(node('h3','',row.label||row.username||row.id),node('span','cid',`#${row.ordinal} · CID ${row.id}`),
        node('div','player',row.username||''),node('span','muted','尚无仓库快照'));
      card.append(accountActions(row.id,null));frag.append(card);
    }
  }
  (compactAccounts?tableBody:list).append(frag);
}

const healthUI=createHealthUI({send,container:$('view-heal')});
const shopUI=createShopPurchaseUI({send,container:$('view-purchase')});
const trainingUI=createTrainingUI({send,toast,container:$('view-training'),getAccounts:()=>accounts,getSnapshot:getAccountSnapshot});

function pokemonCard(row, selectable=false) {
  const cardArt = locationCardArt(row);
  const hasLocationCard = Boolean(row.locationCardId || row.locationCardName || row.locationCardAsset);
  const card = node('article', `pokemon-card${hasLocationCard ? ' has-card' : ''}`);
  if(row.credentialId!=null)card.dataset.pfCid=row.credentialId;
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', `查看 ${row.name || `#${row.speciesId ?? '?'}`} 详情`);

  const artSlot = node('div', 'art-slot');
  const art = node('img', 'pokemon-art');
  art.alt = row.name || `#${row.speciesId ?? '?'}`;
  art.loading = 'lazy';
  const fallback = node('span', 'art-fallback', row.speciesId ? `#${row.speciesId}` : '?');
  fallback.hidden = true;
  artSlot.append(art, fallback);
  applyArtwork(art, row, fallback);

  const body = node('div', 'pokemon-copy');
  body.append(node('h3', '', `${row.name || `#${row.speciesId ?? '?'}`} · CP ${row.cp ?? '?'}`));
  body.append(node('div', 'pokemon-account', `${row.account?.label || row.account?.gameAccount || row.credentialId} · ${row.account?.playerName || ''}`));
  const stats = node('div', 'stats');
  if (row.iv != null) stats.append(chip(`IV ${formatIv(row.iv)}%`));
  if (row.shiny) stats.append(chip('✦ Shiny', 'shiny'));
  if (row.shadow) stats.append(chip('Shadow', 'shadow-badge'));
  if (isPerfectPokemon(row)) stats.append(chip('4★', 'perfect-badge'));
  for (const [label, pvp] of [['GL', row.pvpGreat], ['UL', row.pvpUltra]]) {
    if (pvp) { const badge = chip(pvpText(label, pvp, row), 'pvp-badge'); badge.title = `LPM IV 排名 · 目标 CP ${pvp.cp ?? '?'} · 等级 ${pvp.level ?? '?'}${pvp.capped ? ' · capped' : ''}`; stats.append(badge); }
  }
  if (row.dynamax && !row.gigantamax) stats.append(chip('Dynamax'));
  if (row.gigantamax) stats.append(chip('Gigantamax'));
  if (row.eternamax) stats.append(chip('Eternamax'));
  if (row.xxl) stats.append(chip('XXL'));
  if (row.xxs) stats.append(chip('XXS'));
  if (hasCostume(row)) stats.append(chip(`Costume ${row.costume}`));
  if (hasLocationCard) {
    const badge = chip(row.locationCardName || `Location Card #${row.locationCardId}`, `location${cardArt ? '' : ' missing-art'}`);
    if (!cardArt) { badge.title = 'LPM 当前素材索引没有该背卡图片，保留 ID 等待素材更新'; badge.textContent += ' · 素材缺失'; }
    stats.append(badge);
    applyBackdrop(card, row, badge);
  }
  body.append(stats);
  const stamp=node('small','muted',ageOfSnapshot(row.account?.capturedAt));stamp.title=timeLabel(row.account?.capturedAt);body.append(stamp);
  if(historical(row.credentialId))body.append(chip('仅历史快照'));
  else if(selectable)body.append(captureChoice(row.credentialId));
  card.append(artSlot, body);
  const open = () => showPokemon(row, selectable);
  card.addEventListener('click', open);
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
  });
  return card;
}

function pager(page, pages, onPage, extra = '') {
  return createPagination({page, pages, onPage, className:`pager ${extra}`, label:extra==='item-pager'?'道具库存分页':'账号精灵分页'});
}

function syncModalBodyState() {
  document.body.classList.toggle('modal-open', document.querySelector('.app-dialog[open]') != null);
}

function openDialog(dialog) {
  if(globalThis.pfDesktop&&dialog.id==='account-dialog'&&document.body.classList.contains('warehouse-split')){
    dialog.classList.add('split-account-dialog');document.querySelector('main').append(dialog);if(!dialog.open)dialog.show();syncModalBodyState();return;
  }
  dialog.classList.remove('split-account-dialog');
  if (!dialog.open) dialog.showModal();
  syncModalBodyState();
}

async function showAccount(id, page = 1, resetFilters = false, initialTab = 'pokemon') {
  const newAccount = resetFilters || accountDialogId !== String(id);
  if(newAccount){ accountTab=initialTab; itemQuery=''; itemCategory='all'; itemPage=1; }
  disposeItemArt();
  accountDialogId = String(id);
  accountDialogPage = Math.max(1, page);
  const sequence = ++accountSearchSequence;
  const dialog = $('account-dialog');
  const body = $('dialog-body');
  body.textContent = '';
  body.append(node('p', 'muted', '正在读取这一页…'));
  openDialog(dialog);
  body.scrollTop = 0;
  const missing=document.createElement('button');missing.className='collection-account-open';missing.textContent='查看缺口';missing.setAttribute('aria-label','查看这个账号缺什么');missing.onclick=()=>{dialog.close();void collectionView?.openAccount(id);};body.prepend(missing);
  if (!accountFilterControls || newAccount) {
    accountFilterControls = document.querySelector('.finder-filters').cloneNode(true);
    accountFilterControls.querySelectorAll('.finder-report-options, #finder-normal-field').forEach(el=>el.remove());
    accountFilterControls.classList.add('account-filters');
    accountFilterControls.querySelectorAll('[id]').forEach((el) => { el.id = el.id.replace(/^finder-/, 'account-finder-'); });
    accountFilterControls.querySelectorAll('input').forEach((el) => {
      if (el.type === 'checkbox') el.checked = false;
      else el.value = el.id.endsWith('pvp-rank') ? '100' : '';
    });
    accountFilterControls.querySelectorAll('details').forEach(panel=>{panel.open=false;});
    accountFilterControls.querySelector('#account-finder-pvp').value = '';
    accountFilterControls.querySelector('#account-finder-saved').value = '';
    const findButton=accountFilterControls.querySelector('#account-finder-run');
    findButton.disabled = false;
    findButton.addEventListener('click', () => showAccount(accountDialogId, 1));
    installFinderControls(accountFilterControls,'account-finder',()=>showAccount(accountDialogId,1));
    installSavedSearches(accountFilterControls, 'account-finder', () => showAccount(accountDialogId, 1));
    accountFilterControls.querySelector('input[type="search"]').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) void showAccount(accountDialogId, 1);
    });
  }
  // The filter nodes stay attached while reading; values survive pagination.
  body.prepend(accountFilterControls);
  let snapshot, result;
  try {
    [snapshot, result] = await Promise.all([
      getAccountPokemonPage(id, 1, 12),
      searchPokemonPage({ ...finderFilters('account-finder'), credentialId: String(id) }, accountDialogPage, PAGE_SIZE, accounts),
    ]);
  } catch (error) {
    if (sequence === accountSearchSequence) { body.textContent = ''; body.append(accountFilterControls, node('p', 'muted', `读取失败：${error.message}`)); }
    return;
  }
  if (sequence !== accountSearchSequence) return;
  if (!snapshot) { body.textContent = '该账号的快照已不存在，请更新仓库'; return; }
  if (result.total && result.page > result.pages) return showAccount(id, result.pages);
  body.textContent = '';
  const displayAccount=accounts.find(a=>String(a.credentialId)===String(id))??snapshot.account;
  body.append(node('h2', '', `${displayAccount.label || displayAccount.gameAccount} · ${snapshot.account.playerName || '未知训练师名'}`));
  body.append(node('p', 'muted', `CID ${id}`),missing);
  const tabs=node('div','inventory-account-tabs');
  tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','账号仓库');
  const pokemonPane=node('section','account-pokemon-pane'),itemsPane=node('section','account-items-pane');
  for(const [key,label] of [['pokemon','精灵'],['items','道具背包']]){
    const button=node('button','ghost',label);button.type='button';button.setAttribute('role','tab');button.dataset.accountTab=key;
    button.onclick=()=>{accountTab=key;for(const b of tabs.querySelectorAll('[role=tab]')){b.setAttribute('aria-selected',String(b.dataset.accountTab===key));}pokemonPane.hidden=key!=='pokemon';itemsPane.hidden=key!=='items';disposeItemArt();if(key==='items')renderAccountItems(itemsPane,itemSnapshot);};
    button.setAttribute('aria-selected',String(accountTab===key));tabs.append(button);
  }
  body.append(tabs,pokemonPane,itemsPane);itemSnapshot=snapshot;
  pokemonPane.hidden=accountTab!=='pokemon';itemsPane.hidden=accountTab!=='items';
  pokemonPane.append(node('p','muted',`精灵库存 ${snapshot.total.toLocaleString()} 只 · 匹配 ${result.total.toLocaleString()} 只 · 最近同步 ${timeLabel(snapshot.capturedAt)}`),accountFilterControls);
  if (Number(snapshot.account.inventorySchema ?? 1) < 3) pokemonPane.append(node('p', 'muted', '旧版快照可能缺少 PvP 排名，下次成功采集后补齐。'));
  const reading = snapshot.account.stockCountReading;
  if (reading && reading.at === snapshot.capturedAt)
    pokemonPane.append(node('p','muted',`采集时读数 · 玩家 ${reading.player} 只 · 精灵清单 ${reading.listed} 只`));
  if(snapshot.account.stockWarning)pokemonPane.prepend(node('p','muted',snapshot.account.stockWarning+' · '+(snapshot.capturedAt?'正在显示上次保存的库存':'尚无完整精灵快照')));
  const grid = node('div', 'pokemon-grid');
  result.rows.forEach((row) => grid.append(pokemonCard(row)));
  pokemonPane.append(pager(result.page, result.pages, (nextPage) => showAccount(id, nextPage), 'dialog-pager'),grid,node('p','muted',snapshotText(result)));
  if(accountTab==='items')renderAccountItems(itemsPane,snapshot);
  body.scrollTop = 0;
}

function renderAccountItems(host, snapshot) {
  disposeItemArt();host.replaceChildren();
  const a=snapshot.account, summary=node('div','item-summary');
  summary.append(node('strong','',`道具背包 ${bagUsage(a)}`));
  const at=a.itemsUpdatedAt??a.capturedAt;
  if(a.itemWarning)summary.append(node('p','muted','道具待确认：'+a.itemWarning));
  summary.append(node('p','muted',`最近同步 ${timeLabel(at)} · 离线可查看最后一次快照`));
  const refreshButton=node('button','ghost','刷新此账号');refreshButton.type='button';
  const status=node('p','muted');status.setAttribute('role','status');
  refreshButton.onclick=async()=>{refreshButton.disabled=true;try{const r=await send({cmd:'captureOnlineInventory',ids:[Number(a.credentialId)]});status.textContent=r.ok?'已加入采集队列，请保持账号在线；任务繁忙时会等待。':r.error;}finally{refreshButton.disabled=false;}};
  summary.append(refreshButton,status);host.append(summary);
  const controls=node('div','item-controls'),search=node('input');search.type='search';search.placeholder='搜索道具名称 / ID';search.setAttribute('aria-label','搜索道具');search.value=itemQuery;
  const select=node('select');select.setAttribute('aria-label','道具分类');for(const [value,label] of itemCategories){const o=node('option','',label);o.value=value;select.append(o);}select.value=itemCategory;controls.append(search,select);host.append(controls);
  const results=node('div','item-results');host.append(results);
  const draw=()=>{
    disposeItemArt();results.replaceChildren();
    const rows=itemRows(snapshot.items,a.itemDetails,{query:itemQuery,category:itemCategory}),pages=Math.max(1,Math.ceil(rows.length/36));itemPage=Math.min(itemPage,pages);
    results.append(node('p','muted',`${rows.length} 种道具 · 第 ${itemPage} / ${pages} 页`));
    const grid=node('div','item-grid');
    for(const row of rows.slice((itemPage-1)*36,itemPage*36)){
      const card=node('article','item-card'),slot=node('div','item-art'),img=node('img');img.dataset.itemId=String(row.id);img.alt=row.name;img.width=56;img.height=56;img.decoding='async';slot.append(img);
      const copy=node('div','item-copy');copy.append(node('strong','',row.name),node('small','muted',row.english),node('small','muted',`ID ${row.id}`));card.append(slot,copy,node('strong','item-count',`×${row.count.toLocaleString()}`));grid.append(card);
    }
    if(!rows.length)results.append(node('p','muted',Object.keys(snapshot.items??{}).length?'没有匹配的道具':'这份快照没有道具记录；可在账号在线时刷新。'));
    results.append(pager(itemPage,pages,n=>{itemPage=n;draw();},'item-pager'),grid);disposeItemArt=loadItemArt(grid);
  };
  search.oninput=()=>{itemQuery=search.value;itemPage=1;draw();};select.onchange=()=>{itemCategory=select.value;itemPage=1;draw();};draw();
}

function detailPair(list, name, value) {
  if (value == null || value === '') return;
  list.append(node('dt', '', name), node('dd', '', String(value)));
}

function showPokemon(row, fromFinder = false) {
  const sequence = ++detailSequence;
  const body = $('pokemon-detail-body');
  body.textContent = '';
  const hero = node('section', 'pokemon-detail-hero');
  const cardArt = locationCardArt(row);
  if (cardArt) applyBackdrop(hero, row, null, true);

  const artSlot = node('div', 'detail-art-slot');
  const art = node('img', 'pokemon-detail-art');
  art.alt = row.name || `#${row.speciesId ?? '?'}`;
  const fallback = node('span', 'art-fallback', row.speciesId ? `#${row.speciesId}` : '?');
  fallback.hidden = true;
  artSlot.append(art, fallback);
  applyArtwork(art, row, fallback);

  const copy = node('div', 'pokemon-detail-copy');
  copy.append(node('h2', '', row.name || `#${row.speciesId ?? '?'}`));
  copy.append(node('p', 'muted', `${row.account?.label || row.account?.gameAccount || row.credentialId} · ${row.account?.playerName || ''}`));
  if (fromFinder && row.credentialId != null) {
    const owner = node('button','ghost','查看所属账号的全部库存');
    owner.type = 'button';
    owner.onclick = () => {
      $('pokemon-dialog').close();
      void showAccount(row.credentialId, 1, true);
    };
    copy.append(owner);
  }
  const badges = node('div', 'stats');
  if (row.shiny) badges.append(chip('✦ Shiny', 'shiny'));
  if (row.lucky) badges.append(chip('Lucky'));
  if (row.shadow) badges.append(chip('Shadow'));
  if (isPerfectPokemon(row)) badges.append(chip('4★'));
  if (row.purified) badges.append(chip('Purified'));
  if (row.dynamax) badges.append(chip('Dynamax'));
  if (row.gigantamax) badges.append(chip('Gigantamax'));
  if (row.eternamax) badges.append(chip('Eternamax'));
  if (row.xxl) badges.append(chip('XXL'));
  if (row.xxs) badges.append(chip('XXS'));
  copy.append(badges);
  const list = node('dl', 'detail-list');
  detailPair(list, '图鉴编号', row.speciesId != null ? `#${row.speciesId}` : null);
  detailPair(list, 'CP', row.cp);
  detailPair(list, 'IV', row.iv != null ? `${formatIv(row.iv)}% (${row.attackIv ?? '?'}/${row.defenseIv ?? '?'}/${row.staminaIv ?? '?'})` : null);
  for (const [label, pvp] of [['GL', row.pvpGreat], ['UL', row.pvpUltra]]) {
    if (pvp) detailPair(list, label + ' · LPM IV 排名', `${pvpText(label, pvp, row)} · 目标 CP ${pvp.cp ?? '?'} · 等级 ${pvp.level ?? '?'}${pvp.capped ? ' · capped' : ''}`);
  }
  detailPair(list, '等级', row.level);
  detailPair(list, '昵称', row.nickname);
  detailPair(list, '形态', row.form);
  detailPair(list, '装扮', row.costume);
  detailPair(list, 'Location Card', row.locationCardName || (row.locationCardId ? `#${row.locationCardId}` : null));
  detailPair(list, '素材键', row.locationCardAsset);
  detailPair(list, '游戏账号', row.account?.gameAccount);
  detailPair(list, '训练师名', row.account?.playerName);
  detailPair(list, 'CID', row.credentialId);
  detailPair(list, '实例 ID', row.instanceId);
  copy.append(list);
  if ((row.locationCardId || row.locationCardName || row.locationCardAsset) && !cardArt) {
    copy.append(node('p', 'muted', '已保存背卡 ID；当前 LPM 素材索引尚未收录对应图片，素材更新后可自动匹配。'));
  }
  const unknownBg=!Number(row.locationCardId)&&!!(row.locationCardName||row.locationCardAsset);
  if(row.account?.pokemonComplete!==true||unknownBg){
    copy.append(node('p','muted',unknownBg?'检测到背景，编号尚未读到':'该号精灵快照不完整'));
    const retry=node('button','ghost','只补采这个账号');retry.type='button';retry.onclick=()=>{$('pokemon-dialog').close();prepareCapture([row.credentialId]);};copy.append(retry);
  }
  hero.append(artSlot, copy);
  body.append(hero,candyPanel(row, sequence));
  openDialog($('pokemon-dialog'));
  body.scrollTop = 0;
}

function reportNumber(id,label,step) {
  const field=$(id);
  if (field.validity.badInput || (field.value && (!field.validity.valid || !Number.isSafeInteger(Number(field.value)/step)))) {
    throw Error(label+'请填写'+(step===1?'正整数':'至少 1 级，支持半级'));
  }
  return field.value ? Number(field.value) : null;
}
function finderFilters(prefix = 'finder') {
  const field = (name) => $(`${prefix}-${name}`);
  const query = field('query').value.trim();
  const exactDex = query.match(/^#(\d+)$/);
  return {
    excludedCredentialIds: prefix === 'finder' ? excludedCredentialIds : [],
    includedCredentialIds: prefix === 'finder' && includeEnabled ? includedCredentialIds : null,
    ...parseFinderQuery(query),
    ...(prefix === 'finder' && $('finder-view').value === 'accounts' ? {
      reportMode:'accounts', reportQuery:query, reportRange:$('finder-range').value,
      minLevel:reportNumber('finder-level-min','最低等级',0.5), reportForm:$('finder-form-key').value.trim(),
      minCopies:reportNumber('finder-min-copies','每号至少几只',1), normalMax:$('finder-normal-max').checked
    } : {}),
    excludedSpeciesIds: parseDexList(field('excluded-dex').value),
    legendary: field('legendary').checked,
    speciesId: exactDex ? Number(exactDex[1]) : null,
    minIv: field('iv').value, minCp: field('cp').value,
    shiny: field('shiny').checked, shadow: field('shadow').checked, costume: field('costume').checked,
    perfect: field('perfect').checked, pvpLeague: field('pvp').value, pvpMaxRank: field('pvp-rank').value,
    dynamax: field('dynamax').checked, gigantamax: field('gmax').checked, eternamax: field('emax').checked,
    xxl: field('xxl').checked, xxs: field('xxs').checked, locationCard: field('card').checked, locationCardId: field('card-id').value,
  };
}

function candyPanel(row, sequence) {
  const panel = node('section', 'panel candy-panel');
  panel.append(node('h2', '', '使用 Rare Candy'), node('p', 'muted', '将普通 / XL 神奇糖果兑换为该种类的对应糖果，同种精灵共享。账号需在线，团战中由 LPM 限制使用。'));
  const state = node('p', 'muted candy-state', '先读取该账号当前余额，再选择数量。');
  state.setAttribute('role', 'status');
  const amount = node('input'); amount.type = 'number'; amount.min = '1'; amount.step = '1'; amount.value = '1'; amount.disabled = true;
  amount.setAttribute('aria-label', 'Rare Candy 使用数量');
  const check = node('button', 'ghost', '读取当前 Candy 余额');
  const kind = node('select'); kind.setAttribute('aria-label', 'Candy 类型');
  for (const [id, label] of [[1301, '普通 Rare Candy'], [1302, 'XL Rare Candy']]) { const option = node('option', '', label); option.value = String(id); kind.append(option); }
  const use = node('button', '', '确认使用'); use.disabled = true;
  const acknowledge = node('button', 'ghost', '已人工核对，解除自动用糖锁'); acknowledge.hidden = true;
  const review = node('p', 'candy-review');
  const controls = node('div', 'top-actions'); controls.append(kind, check, amount, use);
  panel.append(state, controls, review, acknowledge);
  let intent = null, busy = false;
  const validCount = () => Number.isSafeInteger(Number(amount.value)) && Number(amount.value) > 0 && Number(amount.value) <= (intent?.available ?? 0);
  const reviewCount = () => {
    acknowledge.hidden = !intent?.needsReview;
    acknowledge.disabled = busy;
    use.disabled = busy || !intent || !validCount();
    review.textContent = intent ? `账号 ${row.account?.label || row.credentialId} / CID ${row.credentialId} → ${row.name}（#${intent.speciesId}），使用 ${amount.value || 0} 个 ${intent.itemId === 1302 ? 'XL' : '普通'} Rare Candy。` : '';
  };
  amount.addEventListener('input', reviewCount);
  acknowledge.addEventListener('click', async () => {
    if (busy || !intent?.needsReview) return;
    busy = true; reviewCount();
    const response = await send({ cmd: 'inventoryCandyAcknowledge', credentialId: row.credentialId, token: intent.token });
    if (sequence !== detailSequence) return;
    busy = false;
    state.textContent = response.ok ? response.data.message : response.error;
    if (response.ok) intent = null;
    reviewCount();
  });
  kind.addEventListener('change', () => { intent = null; amount.disabled = true; reviewCount(); state.textContent = '已切换 Candy 类型，请重新读取余额。'; });
  check.addEventListener('click', async () => {
    if (busy) return;
    busy = true; check.disabled = true; kind.disabled = true; use.disabled = true; intent = null; amount.disabled = true;
    state.textContent = '正在读取在线状态和实际余额…';
    const response = await send({ cmd: 'inventoryCandyPrepare', credentialId: row.credentialId, pokemonKey: row.key, itemId: Number(kind.value) });
    busy = false; check.disabled = false; kind.disabled = false;
    if (sequence !== detailSequence) return;
    if (!response.ok) { state.textContent = response.error; reviewCount(); return; }
    intent = response.data; amount.max = String(intent.available); amount.disabled = intent.available < 1;
    if (!validCount()) amount.value = '1';
    state.textContent = `当前可用：${intent.available} 个 ${intent.itemId === 1302 ? 'XL' : '普通'} Rare Candy。${intent.warning || ''}`;
    reviewCount(); void refresh();
  });
  use.addEventListener('click', async () => {
    if (busy || !intent || !validCount()) return;
    busy = true; use.disabled = true; check.disabled = true; kind.disabled = true; amount.disabled = true;
    state.textContent = '使用请求正在处理，请等待结果…';
    const response = await send({ cmd: 'inventoryCandyUse', credentialId: row.credentialId, token: intent.token, count: Number(amount.value) });
    intent = null; busy = false; check.disabled = false; kind.disabled = false;
    if (sequence !== detailSequence) return;
    state.textContent = response.ok ? `${response.data.message}${response.data.available != null ? ' 当前余额：' + response.data.available : ''}`
      : `${response.error}。请重新读取余额核对结果。`;
    reviewCount(); review.textContent = ''; void refresh();
  });
  return panel;
}

async function runFinder(page = 1, { scroll = true, filters = null } = {}) {
  const sequence = ++finderSearchSequence;finderMatchedIds=[];finderScopeDirty=false;
  const stale = accounts.filter((a) => Number(a.inventorySchema ?? 1) < 3).length;
  $('schema-warning').hidden = !stale;
  $('schema-warning').textContent = `${stale} 个账号为旧版快照，可能缺少 PvP 或体型字段。下一次成功采集会补齐，现有库存保留。`;
  finderPage = Math.max(1, page);
  $('finder-result').textContent = '正在查找并统计全部匹配…';
  $('finder-run').disabled = true;
  try {
    await finderScopeReady;
    if (sequence !== finderSearchSequence) return;
    const searchFilters=filters??finderFilters();
    const reportHost = $('finder-account-report');
    const grouped = searchFilters.reportMode === 'accounts';
    reportHost.hidden = !grouped;
    reportHost.replaceChildren();
    $('pokemon-list').hidden = grouped;
    if (grouped) {
      $('pokemon-list').replaceChildren();
      $('finder-pager').hidden = true;
      $('finder-snapshot-times').textContent = '';
      if (!searchFilters.reportQuery?.trim()) {
        $('finder-result').textContent = '输入一种精灵的名称或编号，再点「查找精灵」。';
        return;
      }
      const matchRange = warehouseAccountMatcher(searchFilters.reportRange, directorySize);
      const include = searchFilters.includedCredentialIds == null ? null : new Set(searchFilters.includedCredentialIds.map(String));
      const excluded = new Set((searchFilters.excludedCredentialIds || []).map(String));
      const scope = accountLookup.filter(row =>
        (historical(row.id) ? showHistory : !activeIds || activeIds.has(row.id)) &&
        (!include || include.has(row.id)) && !excluded.has(row.id) && (!matchRange || matchRange(row)));
      const report = await readSpeciesReport(searchFilters.reportQuery,searchFilters,scope);
      if (sequence !== finderSearchSequence) return;
      if ($('finder-query').value.trim()===searchFilters.reportQuery) {
        observedForms={query:searchFilters.reportQuery,values:report.formOptions};
        void refreshFormOptions();
      }
      const {ids,text} = renderSpeciesReport(reportHost,report,{
        openAccount:id=>showAccount(id,1,true), openPokemon:row=>showPokemon(row,true),
        capture:id=>prepareCapture([id]), historical, age:ageOfSnapshot
      });
      finderMatchedIds=ids;
      $('finder-result').textContent=text;
      $('finder-snapshot-times').textContent=directoryIds===null?'账号目录尚未核实，范围仅包含已知账号。':'';
      inventoryViewState?.searched(searchFilters);
      if(scroll&&!$('view-finder').hidden)$('finder-result').closest('.result-row').scrollIntoView({block:'start'});
      return;
    }
    // Search only local stock, using the last verified full directory. Before
    // first verification the records are unclassified and remain searchable.
    const allowed=new Set(accounts.filter(a=>historical(a.credentialId)?showHistory:!activeIds||activeIds.has(String(a.credentialId))).map(a=>String(a.credentialId)));
    const liveFilters = {...searchFilters, includedCredentialIds: searchFilters.includedCredentialIds == null
      ? [...allowed] : searchFilters.includedCredentialIds.filter(id => allowed.has(String(id)))};
    // A newer search may have been entered while the account directory was loading.
    if (sequence !== finderSearchSequence) return;
    const result = await searchPokemonPage(liveFilters, finderPage, PAGE_SIZE, accounts);
    if (sequence !== finderSearchSequence) return;
    if (result.total && result.page > result.pages) return runFinder(result.pages,{scroll,filters:searchFilters});
    $('finder-snapshot-times').textContent=[snapshotText(result),directoryIds===null?'账号目录尚未核实':''].filter(Boolean).join(' · ');
    finderPage = result.page;
    finderPages = result.pages;finderMatchedIds=result.matchedAccountIds;
    $('finder-result').textContent = `${result.total.toLocaleString()} 个匹配 · 本页 ${result.rows.length} 个${includeEnabled ? ` · 仅指定 ${includedCredentialIds.length} 个账号（排除名单仍生效）` : ''}`;
    $('finder-pager').hidden = result.total === 0;
    finderPager.update({page:result.page,pages:result.pages,total:result.total});
    const list = $('pokemon-list');
    list.textContent = '';
    const frag = document.createDocumentFragment();
    result.rows.forEach((row) => frag.append(pokemonCard(row,true)));
    list.append(frag);
    inventoryViewState?.searched(searchFilters);
    if(scroll&&!$('view-finder').hidden)$('finder-result').closest('.result-row').scrollIntoView({block:'start'});
  } catch (err) {
    if (sequence !== finderSearchSequence) return;
    $('finder-account-report').replaceChildren();
    $('pokemon-list').replaceChildren(); $('finder-pager').hidden = true; $('finder-snapshot-times').textContent='';
    $('finder-result').textContent = '查找失败：' + (err?.message ?? err);
    toast(`查找失败：${err?.message ?? err}`);
  } finally {
    if (sequence === finderSearchSequence) $('finder-run').disabled = false;
  }
}

function updateCaptureStatus(status){
  if (status.ok) {
    $('queue-count').textContent = Number(status.data.pending || 0).toLocaleString();
    if (!$('capture-gap').dataset.edited && document.activeElement !== $('capture-gap')) $('capture-gap').value = status.data.gapMs ?? 1500;
    $('capture-auto').checked = status.data.enabled !== false;
    $('capture-state').textContent = inventoryStatusText(status.data);
  } else $('capture-state').textContent = status.error || '暂时无法读取采集状态';
}
// Polling only updates capture status and the pending-data notice. It never
// replaces visible account lists, collection cards, filters or open dialogs.
function pollInventory(){
 if(pollWork)return pollWork;
 if(displayWork)return Promise.resolve();
 const serial=displayLoadSerial;
 pollWork=(async()=>{
  const [revision,status]=await Promise.all([getAccountRevision(),send({cmd:'getInventoryOverview'})]);
  if(serial!==displayLoadSerial)return;
  updateCaptureStatus(status);
  if(revision!==lastCheckedRevision){lastCheckedRevision=revision;markPendingUpdate();}
 })().finally(()=>{pollWork=null;});return pollWork;
}
let directoryNames=null, directoryRequest=0;
function acceptDirectory(rows){
  finderScopeDirty=true;
  directoryNames=rows;directoryIds=new Set(rows.map(r=>String(r.id)));activeIds=activeDirectory(rows);
  for(const id of selectedCapture)if(historical(id))selectedCapture.delete(id);
  syncCaptureSelection();accountResultCache=null;
}
async function cachedNames(){
  if(directoryNames)return directoryNames;
  const cached=await chrome.storage.local.get(['pokefleet_warehouse_directory_v1','pokefleet_validation_context_v1']).catch(()=>({}));
  if(!directoryNames&&Array.isArray(cached.pokefleet_warehouse_directory_v1?.rows))acceptDirectory(cached.pokefleet_warehouse_directory_v1.rows);
  return directoryNames??cached.pokefleet_validation_context_v1?.credentials??[];
}
async function updateDirectoryNames(refreshFinder=true){
  const request=++directoryRequest;
  const reply=await send({cmd:'getSearchDirectory'}).catch(()=>null);
  if(request!==directoryRequest || !reply?.ok || !Array.isArray(reply.data))return;
  acceptDirectory(reply.data);
  await displayWork;
  if(request!==directoryRequest)return;
  const updated=withDirectoryNames(snapshotRows,directoryNames);
  if(updated.some((a,i)=>a.label!==accounts[i]?.label||a.gameAccount!==accounts[i]?.gameAccount))await refresh();
  else {
    indexAccounts(directoryNames);
    renderAccounts();renderCapacity();void collectionView?.refresh();
  }
  if(refreshFinder && finderSearchSequence && !$('view-finder').hidden)await runFinder(finderPage,{scroll:false});
}
const itemFinder = installItemFinder({
  rows: () => accountLookup, directorySize: () => directorySize,
  openBag: id => showAccount(id, 1, true, 'items'),
  prepareCapture,
  getAccounts, send
});
function indexAccounts(directory){
  directorySize=directory.length;
  accountLookup=warehouseAccountIndex(snapshotRows,directory,accounts);
  itemFinder.updated();
}
function refresh(){
 if(displayWork)return displayWork;
 const revision=pendingRevision;++displayLoadSerial;
 displayWork=(async()=>{
  const [{rows,revision:accountRevision},stats,status,directory]=await Promise.all([getAccountsWithRevision(),inventoryStats(),send({cmd:'getInventoryOverview'}),cachedNames()]);
  snapshotRows=rows;accounts=withDirectoryNames(rows,directory);indexAccounts(directory);trainingUI.refresh();lastCheckedRevision=accountRevision;
  updateCaptureStatus(status);
  $('account-count').textContent=stats.accounts.toLocaleString();
  $('pokemon-count').textContent=stats.pokemon.toLocaleString();
  $('health-count').textContent=rows.filter(row=>effectiveAccountHealth(row,thresholds)==='healthy').length.toLocaleString();
  renderAccounts();renderCapacity();renderExclusions();
  await collectionView?.refresh();
  appliedRevision=revision;updatePendingButton();
 })().finally(()=>{displayWork=null;});return displayWork;
}
async function applyVisibleUpdates(){
 await updateDirectoryNames(false).catch(()=>{});
 const buttons=[$('apply-inventory-updates'),$('apply-account-updates')];for(const button of buttons)button.disabled=true;
 const scrolls=[document.scrollingElement,...document.querySelectorAll('dialog[open],dialog[open] *')].filter(e=>e&&e.scrollHeight>e.clientHeight).map(e=>[e,e.scrollTop,e.scrollLeft]);
 try{
  await refresh();
  if(!$('view-finder').hidden)await runFinder(finderPage,{scroll:false});
  if($('account-dialog').open&&accountDialogId)await showAccount(accountDialogId,accountDialogPage);
  requestAnimationFrame(()=>{for(const [element,top,left] of scrolls)if(element.isConnected){element.scrollTop=top;element.scrollLeft=left;}});
 }catch(error){toast('更新显示失败：'+error.message);}
 finally{for(const button of buttons)button.disabled=false;}
}
for(const id of ['apply-inventory-updates','apply-account-updates'])$(id).addEventListener('click',applyVisibleUpdates);

async function refreshBackupState() {
  if(globalThis.pfDesktop){const s=await pfDesktop.call('desktop.status');$('backup-state').textContent=s.backupFolder?`${s.backupFolder} · 自动文件备份已开启`:'尚未选择自动备份文件夹';return;}
  const handle = await getBackupDirectory();
  let state = '尚未选择文件夹';
  if (handle) {
    const permission = await handle.queryPermission({ mode: 'readwrite' }).catch(() => 'prompt');
    state = `${handle.name} · ${permission === 'granted' ? '自动增量备份已授权' : '下次备份时需重新授权'}`;
  }
  $('backup-state').textContent = state;
}

document.querySelectorAll('.nav').forEach((button) => button.addEventListener('click', () => {
  const wasActive=button.classList.contains('active');
  if(button.dataset.view==='training')void trainingUI.open();
  if(button.dataset.view==='rosters'&&!$('view-rosters').dataset.ready){$('view-rosters').dataset.ready='true';createRosterCenter($('view-rosters'),{onTraining:async id=>{document.querySelector('[data-view=training]').click();await trainingUI.useDynamic(id);}});}
  document.querySelectorAll('.nav').forEach((item) => item.classList.toggle('active', item === button));
  document.querySelectorAll('.view').forEach((view) => { view.hidden = view.id !== `view-${button.dataset.view}`; });
  if (button.dataset.view === 'heal') void healthUI.open(); else healthUI.close();
  if (button.dataset.view === 'purchase') void shopUI.open(); else shopUI.close();
  if (button.dataset.view === 'accounts') renderAccounts();
  if (button.dataset.view === 'item-finder') itemFinder.open();
  if (button.dataset.view === 'finder') {
    renderExclusions();
    if(finderScopeDirty && finderSearchSequence)void runFinder(1,{scroll:false});
  }
  if (!wasActive && document.querySelector('main > nav :focus')===button) {
    document.getElementById('view-'+button.dataset.view).scrollIntoView({block:'start'});
  }
}));
// Search inputs flatten line breaks on paste. Keep each pasted identity separate.
$('account-query').addEventListener('paste',event=>{
  const text=event.clipboardData?.getData('text/plain');
  if (!text || !/[\r\n]/.test(text)) return;
  event.preventDefault();
  const field=event.currentTarget;
  field.setRangeText(text.trim().replace(/[\r\n]+/g,', '),field.selectionStart,field.selectionEnd,'end');
  field.dispatchEvent(new Event('input',{bubbles:true}));
});
let accountSearchTimer;
$('account-query').addEventListener('input',()=>{
  clearTimeout(accountSearchTimer);
  accountPage=1;
  accountSearchTimer=setTimeout(renderAccounts,100);
});
['health-filter', 'capacity-filter'].forEach((id) => $(id).addEventListener('input', () => { accountPage=1; renderAccounts(); }));
let observedForms=null, formRequest=0;
async function refreshFormOptions() {
  const serial=++formRequest, query=$('finder-query').value.trim();
  if ($('finder-view').value!=='accounts') return;
  try {
    const options=await formSuggestions(query,observedForms?.query===query?observedForms.values:[]);
    if(serial===formRequest) $('finder-form-options').replaceChildren(...options.map(({value,label})=>new Option(label,value)));
  } catch { if(serial===formRequest) $('finder-form-options').replaceChildren(); }
}
function syncReportFields() {
  const grouped=$('finder-view').value==='accounts';
  for(const id of ['finder-range-field','finder-report-rules','finder-normal-field']) $(id).hidden=!grouped;
  void refreshFormOptions();
}
$('finder-view').addEventListener('change',()=>{syncReportFields();void runFinder(1,{scroll:false});});
document.querySelector('.finder-filters').addEventListener('filters-loaded',syncReportFields);
$('finder-form-key').addEventListener('focus',refreshFormOptions);
$('finder-query').addEventListener('change',refreshFormOptions);
for(const id of ['finder-range','finder-level-min','finder-form-key','finder-min-copies']) $(id).addEventListener('keydown',event=>{
  if(event.key==='Enter'&&!event.isComposing)void runFinder(1,{scroll:false});
});
installFinderControls(document.querySelector('.finder-filters'),'finder',()=>runFinder(1));
installSavedSearches(document.querySelector('.finder-filters'), 'finder', () => runFinder(1));
$('finder-run').addEventListener('click', () => runFinder(1));
$('finder-query').addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) void runFinder(1); });
const finderPager=createPagination({onPage:page=>runFinder(page),label:'精灵查找分页',idPrefix:'finder'});
$('finder-pager').replaceChildren(finderPager);
$('dialog-close').addEventListener('click', () => $('account-dialog').close());
$('account-dialog').addEventListener('close', () => {disposeItemArt();accountSearchSequence++;});
$('pokemon-dialog-close').addEventListener('click', () => $('pokemon-dialog').close());
document.querySelectorAll('.app-dialog').forEach((dialog) => {
  dialog.addEventListener('close', syncModalBodyState);
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
});
$('theme').addEventListener('click', () => {
  if(globalThis.pfAppearance){void pfAppearance.toggle();return;}
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('inventory-theme', next);
  $('theme').textContent = next === 'dark' ? '☀' : '☾';
  $('theme').title = next === 'dark' ? '切换到亮色主题' : '切换到深色主题';
});
$('capture-online').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const response = await send({ cmd: 'captureOnlineInventory' });
    toast(response.ok ? `已加入后台队列：${response.data.queued} 个在线账号` : response.error);
  } catch (error) {
    toast(`提交采集失败：${error.message}`);
  } finally {
    button.disabled = false;
  }
  void pollInventory().catch(() => {});
});
$('choose-backup').addEventListener('click', async () => {
  if(globalThis.pfDesktop){try{await pfDesktop.call('backup.choose');await refreshBackupState();}catch(e){toast(e.message);}return;}
  try { const handle = await showDirectoryPicker({ mode: 'readwrite' }); await setBackupDirectory(handle); toast('备份文件夹已保存'); await refreshBackupState(); }
  catch (err) { if (err?.name !== 'AbortError') toast(`选择失败：${err?.message ?? err}`); }
});
$('backup-all').addEventListener('click', async () => { try { toast(`已备份 ${await backupAll({ requestPermission: true })} 个账号`); } catch (err) { toast(`备份失败：${err?.message ?? err}`); } });
$('restore-backup').addEventListener('click', async () => {
  if(globalThis.pfDesktop){try{const r=await desktopRestoreDirectory(replaceAccountSnapshot,restorePreview(await getAccounts()),confirmRestore);if(r){toast(`恢复 ${r.restored} 个账号；旧快照跳过 ${r.skipped}，损坏 ${r.failed}`);await refresh();}}catch(e){toast(e.message);}return;}
  try { const handle = await showDirectoryPicker({ mode: 'read' });
    const preview=restorePreview(await getAccounts()),scan=await restoreFromDirectory(handle,preview.inspect);
    if(!confirmRestore(preview.counts,scan.failed))return;
    const result = await restoreFromDirectory(handle);
    toast(`恢复 ${result.restored} 个账号；旧/相同快照跳过 ${result.skipped}，损坏 ${result.failed}`); await refresh(); }
  catch (err) { if (err?.name !== 'AbortError') toast(`恢复失败：${err?.message ?? err}`); }
});
$('clear-index').addEventListener('click', async () => {
  if (!confirm('确定清空所有本地仓库快照和账号排名？备份文件不会删除。')) return;
  try {
    const clearedAt=await clearInventoryIndex();
    localStorage.removeItem('value-finder-checked-cids-v1');
    localStorage.setItem(INVENTORY_CLEAR_KEY,String(clearedAt));
    window.dispatchEvent(new Event(INVENTORY_CLEAR_KEY));
    await refresh();
  } catch(error){toast(error.message);}
});
$('capture-gap').addEventListener('input',()=>{
  $('capture-gap').dataset.edited='1';
  $('gap-state').textContent='间隔尚未保存';
});
$('save-gap').addEventListener('click', async () => {
  const input=$('capture-gap'), value=input.value;
  if(!value||!input.checkValidity()){$('gap-state').textContent='请填写 250 至 60000 毫秒。';return;}
  $('save-gap').disabled=true;
  try{
    const response=await send({cmd:'setInventoryCaptureGap',gapMs:Number(value)});
    if(input.value!==value)return;
    if(response.ok){delete input.dataset.edited;input.value=response.data.gapMs;}
    $('gap-state').textContent=response.ok?'已保存 '+response.data.gapMs+' 毫秒':response.error;
  }finally{$('save-gap').disabled=false;}
});

if(globalThis.pfAppearance)void pfAppearance.ready.then(()=>pfAppearance.apply());
else document.documentElement.dataset.theme = localStorage.getItem('inventory-theme') || 'dark';
$('theme').textContent = document.documentElement.dataset.theme === 'dark' ? '☀' : '☾';
chrome.runtime.onMessage.addListener(message=>{if(message?.evt==='job' && message.job?.kind==='valueLabel' && ['done','failed','stopped'].includes(message.job.state)){void updateDirectoryNames().catch(()=>{});}
  if(['inventoryCaptured','collectionDiagnosticUpdated'].includes(message?.evt)){markPendingUpdate();void pollInventory().catch(()=>{});}});
async function refreshAssets(force = false) {
  if (force) $('refresh-assets').disabled = true;
  try {
    locationAssets = await loadLocationCardAssets({ force });
    if (updateCardPreviewCatalog(locationAssets, force)) document.dispatchEvent(new Event('warehouse-artwork-refreshed'));
    const state = artworkStatus();
    const unavailable = state.errors.map(message => message.split(' ')[0].replace('wwm/', 'WWM ').replace('lpm/', 'LPM ').replace('pokemon', '精灵').replace('background', '背景'));
    const result = unavailable.length ? unavailable.join('、')+'目录未连接，沿用可用素材' : 'WWM 与 LPM 的精灵和背景目录已就绪';
    $('assets-state').textContent = `素材目录检查：${timeLabel(state.checkedAt)} · ${result}。打开本页时每 15 分钟检查，目录缓存最长 24 小时。`;
    if (force && !$('view-finder').hidden) await runFinder(finderPage, { scroll: false });
    if (force) toast(result);
  } catch (error) { if (force) toast(`素材更新失败：${error.message}`); }
  finally { if(force) $('refresh-assets').disabled = false; }
}
$('refresh-assets').addEventListener('click', () => refreshAssets(true));
setInterval(() => {
  if (!document.hidden && ['accounts','finder','scores'].some(view => !$('view-'+view).hidden)) void refreshAssets();
}, 15 * 60000);

let archiveBusy = false;
const setArchiveBusy = (busy) => { archiveBusy = busy; $('archive-save').disabled = busy; $('archive-restore').disabled = busy; };
$('archive-save').addEventListener('click', async () => {
  if (archiveBusy) return;
  setArchiveBusy(true);
  try {
    const suggestedName=`PokeFleetBackup-${new Date().toISOString().slice(0,10)}.zip`;
    const native=globalThis.pfDesktop?await desktopArchiveWriter(suggestedName):null;
    const handle = native??await showSaveFilePicker({ suggestedName,
      types: [{ description: 'PokeFleet 库存备份', accept: { 'application/zip': ['.zip'] } }] });
    const writer = native?.writer??await handle.createWritable();
    const count = await exportInventoryArchive(writer, (done, total) => { $('archive-state').textContent = `正在生成备份 ${done}/${total}…`; });
    $('archive-state').textContent = `备份完成：${count} 个账号。请将 ${handle.name} 作为原文件上传 WPS；恢复时下载同一个 ZIP。`;
  } catch (error) { if (error.name !== 'AbortError') $('archive-state').textContent = `备份未完成：${error.message}`; }
  finally { setArchiveBusy(false); }
});
$('archive-restore').addEventListener('click', () => { if (!archiveBusy) $('archive-file').click(); });
$('archive-file').addEventListener('change', async () => {
  const file = $('archive-file').files[0];
  if (!file || archiveBusy) return;
  setArchiveBusy(true);
  try {
    $('archive-state').textContent='正在检查备份包…';
    const preview=restorePreview(await getAccounts()),scan=await restoreInventoryArchive(file,undefined,preview.inspect);
    if(!confirmRestore(preview.counts,scan.failed)){$('archive-state').textContent='已取消恢复';return;}
    const result = await restoreInventoryArchive(file, (r) => { $('archive-state').textContent = `正在恢复：成功 ${r.restored}，旧数据跳过 ${r.skipped}，无效 ${r.failed}`; });
    $('archive-state').textContent = `恢复完成：成功 ${result.restored}，旧数据跳过 ${result.skipped}，无效 ${result.failed}`;
    await refresh();
  } catch (error) { $('archive-state').textContent = `恢复提示：${error.message}`; await refresh(); }
  finally { $('archive-file').value = ''; setArchiveBusy(false); }
});

// A slow image host must not delay installing the Drive button handlers below.
void refreshAssets();
await Promise.all([refresh(), refreshBackupState()]);
void updateDirectoryNames().catch(()=>{});

if(globalThis.pfDesktop){
  $('drive-help').parentElement.replaceChildren('使用 Desktop app 类型的 OAuth 客户端。将客户端 ID 填在这里，如需密钥，请到桌面设置的「备份与恢复」中保存。回调地址由桌面版自动生成。');
}
let driveBusy = false;
async function refreshDrive(fill = false) {
  const response = await send({ cmd: 'inventoryDriveStatus' });
  if (!response.ok) { $('drive-state').textContent = response.error; return; }
  const status = response.data;
  if (fill) { $('drive-client').value = status.clientId; $('drive-auto').checked = status.auto; }
  $('drive-redirect').textContent = status.redirectUrl;
  const job = status.job;
  $('drive-state').textContent = `${status.clientId ? (status.authorized ? '已授权' : '未授权或需续期') : '尚未配置'}${job ?
    ` · ${job.mode === 'restore' ? '恢复' : '备份'}：${({ running: '进行中', done: '完成', paused: '已暂停' })[job.state]} ${job.cursor ?? 0}/${job.total ?? job.entries?.length ?? '?'} · 成功 ${job.saved ?? 0} / 跳过 ${job.skipped ?? 0} / 无效 ${job.failed ?? 0}${job.error ? ' · ' + job.error : ''}` : ''}`;
  $('drive-resume').disabled = driveBusy || job?.state !== 'paused';
}
async function driveAction(cmd, extra = {}) {
  if (driveBusy) return;
  driveBusy = true;
  const buttons = ['drive-save','drive-connect','drive-backup','drive-restore','drive-resume'];
  buttons.forEach((id) => { $(id).disabled = true; });
  try {
    if(cmd==='inventoryDriveStart'&&extra.mode==='restore'){
      const plan=await send({cmd:'inventoryDrivePreview'});if(!plan.ok)throw Error(plan.error);
      if(!confirmRestore(plan.data,plan.data.unknown,true))return;
    }
    const response = await send({ cmd, ...extra });
    if (!response.ok) throw new Error(response.error);
    toast('操作已接受，进度显示在 Google Drive 区域');
  } catch (error) { toast(error.message); }
  finally {
    driveBusy = false;
    buttons.forEach((id) => { $(id).disabled = false; });
    await refreshDrive();
  }
}
$('drive-save').addEventListener('click', () => driveAction('inventoryDriveConfigure', { clientId: $('drive-client').value, auto: $('drive-auto').checked }));
$('drive-connect').addEventListener('click', () => driveAction('inventoryDriveAuthorize'));
$('drive-backup').addEventListener('click', () => driveAction('inventoryDriveStart', { mode: 'backup' }));
$('drive-restore').addEventListener('click', () => driveAction('inventoryDriveStart', { mode: 'restore' }));
$('drive-resume').addEventListener('click', () => driveAction('inventoryDriveResume'));
await refreshDrive(true);
setInterval(() => { if (!$('view-backup').hidden && !driveBusy) { void refreshDrive(); if(!fullCapture.active())void pollInventory().catch(()=>{}); } }, 5000);

function renderExclusions() {
  renderInclusions();
  const excluded = new Set(excludedCredentialIds);
  $('exclude-panel').querySelector('summary').textContent = '排除名单 · ' + excluded.size + ' 个';
  if (!$('exclude-panel').open || $('view-finder').hidden) return;
  const q = accountSearchKey($('exclude-query').value);
  const known = new Set();
  const matches = [];
  for (const account of accounts) {
    const id = String(account.credentialId);
    known.add(id);
    const label = `${account.label || account.gameAccount || '账号'} · ${account.gameAccount || ''} · CID ${id}`;
    if (!q || accountSearchKey(label).includes(q)) matches.push({id,label});
  }
  for (const id of excluded) {
    if (!known.has(id) && (!q || accountSearchKey('CID '+id).includes(q))) matches.push({id,label:`CID ${id}（当前无快照，仍保留排除）`});
  }
  $('exclude-count').textContent = `已排除 ${excluded.size} 个账号 · 筛选匹配 ${matches.length} 个`;
  const pages = Math.max(1,Math.ceil(matches.length / 100));
  exclusionPage = Math.min(exclusionPage,pages);
  exclusionPager.hidden = pages === 1;
  exclusionPager.update({page:exclusionPage,pages,total:matches.length});
  const frag = document.createDocumentFragment();
  for(const {id,label} of matches.slice((exclusionPage-1)*100,exclusionPage*100)){
    const row = node('label');
    const check = node('input');
    check.type = 'checkbox'; check.dataset.cid = id; check.checked = excluded.has(id);
    row.append(check,document.createTextNode(label)); frag.append(row);
  }
  $('exclude-list').replaceChildren(frag);
}
$('exclude-list').addEventListener('change',event=>{
  const id=event.target.dataset.cid;
  if(!id)return;
  const next=new Set(excludedCredentialIds);
  if(event.target.checked)next.add(id);else next.delete(id);
  saveExclusions([...next]);
});
$('include-panel').addEventListener('toggle',renderInclusions);
$('exclude-panel').addEventListener('toggle',renderExclusions);
function saveExclusions(ids) {
  excludedCredentialIds = ids;
  excludeSave = excludeSave.catch(() => {}).then(() => chrome.storage.local.set({ [EXCLUDE_KEY]: ids }))
    .catch(err => toast(`排除名单保存失败：${err.message}`));
  renderExclusions(); void runFinder(1, { scroll: false });
}
$('exclude-query').addEventListener('input', () => { exclusionPage=1; renderExclusions(); });
$('exclude-clear').addEventListener('click', () => saveExclusions([]));
function inclusionMatches() {
  const q = accountSearchKey($('include-query').value);
  return accounts.filter(account => [account.credentialId, account.label, account.gameAccount, account.playerName]
    .some(value => value != null && accountSearchKey(value).includes(q)));
}
function renderInclusions() {
  const selected = new Set(includedCredentialIds), excluded = new Set(excludedCredentialIds);
  $('include-enabled').checked = includeEnabled;
  $('include-panel').querySelector('summary').textContent = includeEnabled ? '仅搜索指定账号 · 已选 ' + selected.size + ' 个' : '账号范围 · 全部可用账号';
  if (!$('include-panel').open || $('view-finder').hidden) return;
  const matches = inclusionMatches();
  const conflicts = includedCredentialIds.filter(id => excluded.has(id)).length;
  $('include-count').textContent = `已选 ${selected.size} 个 · 其中 ${conflicts} 个被排除 · 匹配 ${matches.length} 个`;
  const list = $('include-list'); list.textContent = '';
  const addRow = (id, label) => {
    const row = node('label'); row.style.display = 'block';
    const check = node('input'); check.type = 'checkbox'; check.checked = selected.has(id);
    check.addEventListener('change', () => {
      const next = new Set(includedCredentialIds);
      if (check.checked) {includeEnabled=true;next.add(id);} else next.delete(id);
      saveInclusions([...next]);
    });
    row.append(check, document.createTextNode(`${label}${excluded.has(id) ? '（已排除）' : ''}`)); list.append(row);
  };
  const perPage=100, pages=Math.max(1,Math.ceil(matches.length/perPage));
  inclusionPage=Math.min(inclusionPage,pages);
  inclusionPager.hidden=pages===1;
  inclusionPager.update({page:inclusionPage,pages,total:matches.length});
  for (const a of matches.slice((inclusionPage-1)*perPage,inclusionPage*perPage)) addRow(String(a.credentialId), `${a.label || '账号'} · ${a.gameAccount || ''} · CID ${a.credentialId}`);
  const known = new Set(accounts.map(a => String(a.credentialId)));
  for (const id of selected) if (!known.has(id)) addRow(id, `CID ${id}（尚无库存快照）`);
}
function saveInclusions(ids = includedCredentialIds) {
  includedCredentialIds = [...new Set(ids.map(String))];
  const value = { enabled: includeEnabled, ids: [...includedCredentialIds] };
  includeSave = includeSave.catch(() => {}).then(() => chrome.storage.local.set({ [INCLUDE_KEY]: value }))
    .catch(err => toast(`指定账号保存失败：${err.message}`));
  renderInclusions(); void runFinder(1, { scroll: false });
}
$('include-enabled').addEventListener('change', () => { includeEnabled = $('include-enabled').checked; saveInclusions(); });
$('include-query').addEventListener('input',()=>{inclusionPage=1;renderInclusions();$('include-list').scrollTop=0;});
$('include-clear').addEventListener('click', () => saveInclusions([]));
$('include-select-filtered').addEventListener('click', () => {includeEnabled=true;saveInclusions([...includedCredentialIds, ...inclusionMatches().map(a => String(a.credentialId))]);});
$('include-add').addEventListener('click', () => {
  if(!$('include-paste').value.trim()){$('include-feedback').textContent='请先粘贴账号名单。';return;}
  includeEnabled=true;
  const result = resolveFinderAccounts($('include-paste').value, accounts);
  $('include-feedback').textContent = `匹配 ${result.ids.length} 个；未找到 ${result.missing.length} 个${result.missing.length ? `：${result.missing.slice(0, 5).join('、')}` : ''}；重名 ${result.ambiguous.length} 个${result.ambiguous.length ? `：${result.ambiguous.slice(0, 5).join('、')}（请用 CID 指定）` : ''}。未找到／重名条目不会自动加入。`;
  saveInclusions([...includedCredentialIds, ...result.ids]);
});
$('capture-auto').addEventListener('change', async () => {
  const r = await send({ cmd: 'configureInventoryCapture', enabled: $('capture-auto').checked });
  if (!r.ok) toast(r.error); await pollInventory();
});
$('capture-stop').addEventListener('click', async () => {
  const r = await send({ cmd: 'stopInventoryCapture' });
  toast(r.ok ? '已停止采集；仅采集作业如有账号在线，会继续安全收队' : r.error); await pollInventory();
});
$('capture-resume').addEventListener('click', async () => {
  const r = await send({ cmd: 'resumeInventoryCapture' });
  toast(r.ok ? '已恢复；自动模式将在后续挂机批次采集' : r.error); await pollInventory();
});
function prepareCapture(ids){
  ids=ids.filter(id=>!historical(id));
  if(!ids.length){toast('没有可补采的当前账号');return;}
  document.querySelector('[data-view="backup"]').click();fullCapture.choose([...new Set(ids.map(Number))]);$('capture-run').scrollIntoView({block:'start'});
}
document.addEventListener('pf-prepare-capture',event=>prepareCapture(event.detail));
for(const box of document.querySelectorAll('[data-show-history]'))box.onchange=()=>{
  showHistory=box.checked;finderScopeDirty=true;accountResultCache=null;accountPage=1;
  for(const other of document.querySelectorAll('[data-show-history]'))other.checked=showHistory;
  renderAccounts();if(!$('view-finder').hidden)void runFinder(1,{scroll:false});
};
for(const b of document.querySelectorAll('[data-recapture]'))b.onclick=()=>prepareCapture([...selectedCapture].filter(id=>!historical(id)));
for(const b of document.querySelectorAll('[data-clear-recapture]'))b.onclick=()=>{selectedCapture.clear();syncCaptureSelection();};
const repair=document.createElement('button');repair.type='button';repair.textContent='补采缺失或待确认的账号';
repair.onclick=()=>prepareCapture(currentWarehouseRows().filter(r=>!r.snapshot||r.snapshot.pokemonComplete!==true||r.snapshot.stockWarning||r.snapshot.itemWarning).map(r=>r.id));
$('account-actions').append(repair);
const fullCapture = installCaptureProgress({send,toast,onSaved:markPendingUpdate});

finderScopeReady = Promise.all([chrome.storage.local.get(EXCLUDE_KEY), chrome.storage.local.get(INCLUDE_KEY)]).then(([got, included]) => {
  excludedCredentialIds = Array.isArray(got[EXCLUDE_KEY]) ? got[EXCLUDE_KEY].map(String) : [];
  includeEnabled = included[INCLUDE_KEY]?.enabled === true;
  includedCredentialIds = Array.isArray(included[INCLUDE_KEY]?.ids) ? included[INCLUDE_KEY].ids.map(String) : [];
  renderExclusions();
});
chrome.runtime.onMessage.addListener(message => {
  if (message?.evt === 'fleet') {
    const f = message.fleet;
    if(!f?.inventoryProgress && f?.taskSummary?.includes('仅采集') && !fullCapture.active())
      $('capture-only-state').textContent = '旧版采集 · '+f.message;

  }
});
setInterval(() => { if (!document.hidden&&!fullCapture.active()) void pollInventory().catch(() => {}); }, 5000);

renderCapacity = installCapacity({ getAccounts: () => accounts.filter(a=>!historical(a.credentialId)), refresh, send, showAccount, getThresholds: () => thresholds, setThresholds });
for (const kind of ['pokemon', 'item']) $('health-' + kind + '-threshold').addEventListener('change', event => {
  try { setThresholds({ [kind]: event.target.value }); $('health-threshold-message').textContent = '达到阈值即标记；设置已保存。'; }
  catch (error) { $('health-threshold-message').textContent = error.message; }
});
$('health-clean-pokemon').onclick = () => renderCapacity.open('pokemon');
$('health-clean-items').onclick = () => renderCapacity.open('item');
chrome.storage.local.get(CAPACITY_SETTINGS_KEY).then(got => {
  if (!thresholdEdited) {
    thresholds = capacitySettings(got[CAPACITY_SETTINGS_KEY] ?? {});
    for (const kind of ['pokemon', 'item']) $('health-' + kind + '-threshold').value = thresholds[kind];
    renderAccounts(); renderCapacity();
  }
}).catch(error => toast('容量设置读取失败：' + error.message));
renderCapacity();

collectionView = installCollection({onPendingUpdate:markPendingUpdate,getAccounts:()=>showHistory?accounts:accounts.filter(a=>!historical(a.credentialId)),showAccount,showPokemon,send,toast,openFinder:(id,category)=>{
  document.querySelector('[data-view="finder"]').click();
  for(const control of document.querySelectorAll('.finder-filters input')){if(control.type==='checkbox')control.checked=false;else if(!['finder-save-name','finder-pvp-rank'].includes(control.id))control.value='';}
  $('finder-pvp').value='';$('finder-query').value='#'+id;
  const checkbox=$('finder-'+({gigantamax:'gmax',background:'card'}[category]??category));if(checkbox?.type==='checkbox')checkbox.checked=true;
  document.querySelector('.finder-filters').dispatchEvent(new Event('filters-loaded'));
  void runFinder(1);
}});

if(location.hash==='#heal')document.querySelector('[data-view=heal]').click();
if(location.hash==='#purchase')document.querySelector('[data-view=purchase]').click();
if(location.hash==='#training')document.querySelector('[data-view=training]').click();
if(location.hash==='#rosters')document.querySelector('[data-view=rosters]').click();

inventoryViewState=installInventoryViewState({document,storage:localStorage,key:'pokefleet_inventory_view_v1'+(new URLSearchParams(location.search).has('detached')?':detached':''),readSearch:()=>({page:finderPage,accountPage}),restoreSearch:s=>{finderPage=Math.max(1,Number(s?.page)||1);accountPage=Math.max(1,Number(s?.accountPage)||1);},runSearch:(page,filters)=>runFinder(page,{scroll:false,filters}),ready:new Promise(resolve=>{if(document.readyState==='complete')resolve();else addEventListener('load',resolve,{once:true});}).then(()=>finderScopeReady)});

// Only consume a matching, single-use request from this tab and workspace.
// A reloaded URL alone can never add a second training target.
if(globalThis.pfDesktop){
  const receiveQuickDex=async nonce=>{
    if(!nonce||typeof nonce!=='string')return;
    const key='pokefleet_quickdex_request_v1';
    const req=JSON.parse(sessionStorage.getItem(key)||'null');
    if(!req||req.nonce!==nonce)return;
    sessionStorage.removeItem(key);
    const {view,id,form,shiny}=req;
    if(!Number.isSafeInteger(id)||id<1||id>1025||!(form===null||Number.isSafeInteger(form)&&form>0)
      ||typeof shiny!=='boolean'||!['finder','training'].includes(view)||!Number.isFinite(req.at)
      ||Math.abs(Date.now()-req.at)>60000)throw Error('图鉴跳转请求已失效，请重新选择。');
    await inventoryViewState.restored;
    document.querySelector('button.nav[data-view="'+view+'"]').click();
    document.querySelector('main').scrollTop=0;
    if(view==='training'){await trainingUI.addFromDex(req);return;}
    // Reset unrelated constraints while respecting the saved account scope
    // and exclusions. Use a numeric species ID to bypass nickname collisions.
    for(const control of document.querySelectorAll('.finder-filters input')){
      if(control.type==='checkbox')control.checked=false;
      else if(!['finder-range','finder-save-name','finder-pvp-rank'].includes(control.id))control.value='';
    }
    $('finder-view').value='accounts';
    $('finder-pvp').value='';
    $('finder-query').value='#'+id;
    $('finder-shiny').checked=shiny;
    $('finder-form-key').value=form??'';
    document.querySelector('.finder-filters').dispatchEvent(new Event('filters-loaded'));
    await runFinder(1);
  };
  const consume=nonce=>receiveQuickDex(nonce).catch(e=>toast('图鉴速查 · '+e.message));
  document.addEventListener('pokefleet:quickdex',e=>{e.preventDefault();void consume(e.detail);});
  void consume(new URLSearchParams(location.search).get('quickdex'));
}
