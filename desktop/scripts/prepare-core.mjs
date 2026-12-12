import fs from 'node:fs/promises';import path from 'node:path';import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
await fs.rm(path.join(root,'core'),{recursive:true,force:true});
await fs.cp(path.join(root,'../extension'),path.join(root,'core'),{recursive:true});
await fs.writeFile(path.join(root,'core/package.json'),JSON.stringify({type:'module'}));
for(const file of ['popup/popup.html','inventory/dashboard.html','rename/index.html']) {
 const p=path.join(root,'core',file);let html=await fs.readFile(p,'utf8');
 const page=file.startsWith('popup/')?'console':file.startsWith('rename/')?'rename':'inventory';
 html=html.replace('<head>','<head>\n<script type="module" src="/renderer-adapter.js"></script>');
 // Both html and body inherit the popup size. Load desktop overrides last.
 html=html.replace('</head>','<link rel="stylesheet" href="/desktop.css"><link rel="stylesheet" href="/polish.css"><link rel="stylesheet" href="/refinement.css"><link rel="stylesheet" href="/workspace.css"><link rel="stylesheet" href="/reference-design.css"><link rel="stylesheet" href="/feature-ui.css"><link rel="stylesheet" href="/pokedex.css">\n<script type="module" src="/navigation.js"></script>\n</head>');
 html=html.replace('<html ','<html class="desktop-root" ').replace('<body>',`<body class="desktop-page desktop-${page}" data-desktop-page="${page}">`);
 if(file.includes('dashboard'))html=html.replace('href="help.html#google"','href="/desktop.html"').replace('配置时复制此重定向地址：','桌面版自动生成临时回调地址，无需手填：');
 await fs.writeFile(p,html);
}
console.log('Prepared desktop core from extension v'+JSON.parse(await fs.readFile(path.join(root,'core/manifest.json'),'utf8')).version);
