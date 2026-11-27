// Measure the PokeFleet pane itself. An adjacent native LPM view does not shrink the viewport.
export function installWorkspaceLayout(sidebar) {
  const body = document.body;
  const main = body.querySelector(':scope > main, :scope > #view-main');
  const warehouseNav = body.classList.contains('desktop-inventory') ? main?.querySelector(':scope > nav') : null;
  if (warehouseNav) groupWarehouseTabs(warehouseNav);
  let frame = 0;
  function measure() {
    frame = 0;
    const width = body.getBoundingClientRect().width;
    body.toggleAttribute('data-compact-nav', width < 1150);
    const content = main?.getBoundingClientRect().width || width - sidebar.getBoundingClientRect().width;
    body.dataset.paneSize = content < 760 ? 'compact' : content < 1030 ? 'medium' : 'wide';

  }
  const observer = new ResizeObserver(() => {
    if (!frame) frame = requestAnimationFrame(measure);
  });
  observer.observe(body);
  if (main) observer.observe(main);
  measure();
  window.addEventListener('pagehide', () => { observer.disconnect(); cancelAnimationFrame(frame); }, {once:true});

  const filters = body.querySelector('.vf-side');
  if (filters) {
    const disclosure = document.createElement('details');
    disclosure.className = 'account-filter-disclosure';
    const summary = document.createElement('summary');
    summary.textContent = '筛选指标与评分设置';
    filters.before(disclosure);
    disclosure.append(summary,filters);
    let narrow;
    const parent = disclosure.parentElement;
    const fit = () => {
      const width = parent.getBoundingClientRect().width;
      if (!width) return;
      const next = width < 850;
      if (next !== narrow) {
        narrow = next;
        parent.toggleAttribute('data-stack-filters',next);
        disclosure.open = !next;
      }
    };
    const watch = new ResizeObserver(fit);
    watch.observe(parent);
    fit();
    window.addEventListener('pagehide',()=>watch.disconnect(),{once:true});
  }
  const actions = body.querySelector('.topbar .top-actions');
  if (actions) {
    const more = document.createElement('details'), label = document.createElement('summary'), menu = document.createElement('div');
    more.className = 'warehouse-tools-menu';
    label.textContent = '更多工具';
    for (const id of ['capture-online','refresh-assets','theme']) {
      const control = actions.querySelector('#'+id);
      if (control) menu.append(control);
    }
    more.append(label,menu); actions.append(more);
    menu.addEventListener('click',e=>{if(e.target.closest('button')) more.open=false;});
    document.addEventListener('click',e=>{if(more.open&&!more.contains(e.target)) more.open=false;});
    more.addEventListener('keydown',e=>{if(e.key==='Escape'){more.open=false;label.focus();}});
  }
}

// Wrap at group boundaries so eight destinations form 8, 4+4 or four pairs.
// Move the original buttons so hotkeys, saved views and click listeners keep working.
function groupWarehouseTabs(nav) {
  nav.setAttribute('aria-label','仓库页面');
  nav.classList.add('warehouse-page-nav');
  const buttons = [...nav.querySelectorAll(':scope > button.nav')];
  for (let i = 0; i < buttons.length; i += 4) {
    const group = document.createElement('div');
    group.className = 'warehouse-tab-group';
    for (let j = i; j < Math.min(i + 4, buttons.length); j += 2) {
      const pair = document.createElement('div');
      pair.className = 'warehouse-tab-pair';
      pair.append(...buttons.slice(j, j + 2));
      group.append(pair);
    }
    nav.append(group);
  }
}
