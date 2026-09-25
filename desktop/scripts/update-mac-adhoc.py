#!/usr/bin/env python3
"""Refresh existing ad-hoc seals after replacing only resources and Info.plist.
Refuses developer signatures; preserves the Electron Mach-O layout.
"""
import hashlib,pathlib,plistlib,struct,sys
app,version,header_hash=sys.argv[1:];c=pathlib.Path(app)/'Contents'
ip=c/'Info.plist';meta=plistlib.loads(ip.read_bytes());meta['CFBundleVersion']=meta['CFBundleShortVersionString']=version
meta['ElectronAsarIntegrity']={'Resources/app.asar':{'algorithm':'SHA256','hash':header_hash}}
ip.write_bytes(plistlib.dumps(meta,sort_keys=False))
rp=c/'_CodeSignature/CodeResources';resources=plistlib.loads(rp.read_bytes())
for key in ['files','files2']:
 for name,value in resources.get(key,{}).items():
  if name!='Resources/app.asar':continue
  data=(c/name).read_bytes()
  if isinstance(value,bytes):resources[key][name]=hashlib.sha1(data).digest()
  else:
   for field,fn in [('hash',hashlib.sha1),('hash2',hashlib.sha256)]:
    if field in value:value[field]=fn(data).digest()
rp.write_bytes(plistlib.dumps(resources,sort_keys=False))
bp=c/'MacOS'/meta['CFBundleExecutable'];binary=bytearray(bp.read_bytes());u32=lambda b,o:struct.unpack_from('<I',b,o)[0];be=lambda b,o:struct.unpack_from('>I',b,o)[0]
assert binary[:4]==b'\xcf\xfa\xed\xfe';o=32;sigoff=None
for _ in range(u32(binary,16)):
 cmd,size=struct.unpack_from('<II',binary,o)
 if cmd==0x1d:sigoff,siglen=struct.unpack_from('<II',binary,o+8)
 o+=size
assert sigoff is not None;sig=bytearray(binary[sigoff:sigoff+siglen]);assert be(sig,0)==0xfade0cc0
parts={}
for i in range(be(sig,8)):
 typ,off=struct.unpack_from('>II',sig,12+8*i);parts[typ]=(off,sig[off:off+be(sig,off+4)])
for typ,(start,cd) in parts.items():
 if be(cd,0)!=0xfade0c02:continue
 assert be(cd,12)&2,'Refusing to replace a non-ad-hoc signature'
 hs,ht,ps=cd[36],cd[37],cd[39];fn={1:hashlib.sha1,2:hashlib.sha256,3:hashlib.sha256,4:hashlib.sha384}[ht];digest=lambda b:fn(b).digest()[:hs]
 offset,special,pages,limit=be(cd,16),be(cd,24),be(cd,28),be(cd,32);page=1<<ps
 for i in range(pages):cd[offset+i*hs:offset+(i+1)*hs]=digest(binary[i*page:min((i+1)*page,limit)])
 for slot,data in {1:ip.read_bytes(),3:rp.read_bytes()}.items():
  if slot<=special:cd[offset-slot*hs:offset-(slot-1)*hs]=digest(data)
 sig[start:start+len(cd)]=cd
binary[sigoff:sigoff+siglen]=sig;bp.write_bytes(binary)
print('Refreshed existing ad-hoc resource/code directory seals:',version)
