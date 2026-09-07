import fs from 'node:fs/promises';import path from 'node:path';import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
await fs.rm(path.join(root,'core'),{recursive:true,force:true});
await fs.cp(path.join(root,'../extension'),path.join(root,'core'),{recursive:true});
await fs.writeFile(path.join(root,'core/package.json'),JSON.stringify({type:'module'}));
for(const file of ['popup/popup.html','inventory/dashboard.html']) {
 const p=path.join(root,'core',file);let html=await fs.readFile(p,'utf8');
 html=html.replace('<head>','<head>\n<script type="module" src="/renderer-adapter.js"></script>\n<link rel="stylesheet" href="/desktop.css">');
 html=html.replace('<body>','<body>\n<nav class="desktop-nav"><b>PokeFleet Desktop</b><button data-open="console">控制台</button><button data-open="inventory">仓库</button><button data-open="settings">桌面设置</button><span>关闭窗口后继续运行 · 从菜单退出</span></nav><script type="module" src="/navigation.js"></script>');
 if(file.includes('dashboard'))html=html.replace('href="help.html#google"','href="/desktop.html"').replace('配置时复制此重定向地址：','桌面版自动生成临时回调地址，无需手填：');
 await fs.writeFile(p,html);
}
console.log('Prepared desktop core from extension v'+JSON.parse(await fs.readFile(path.join(root,'core/manifest.json'),'utf8')).version);
