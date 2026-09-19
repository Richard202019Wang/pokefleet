"""Build offline fingerprints from downloaded game/catalog originals and a reviewed pair manifest.
Usage: build-background-evidence.py ASSET_DIRECTORY REVIEWED_PAIRS_JSON OUTPUT_JSON
Reviewed pairs must have been inspected before being included; similarity alone is not a review.
"""
import sys,json,hashlib,math
import numpy as np
from pathlib import Path
from PIL import Image
from datetime import datetime,timezone
root,pairs,out=map(Path,sys.argv[1:])
def fingerprint(p):
 im=Image.open(p).convert('RGBA');rgba=np.asarray(im,dtype=np.float64);a=rgba[:,:,3:4]/255;rgb=rgba[:,:,:3]*a+255*(1-a)
 def sample(size):
  values=[]
  for y in range(size):
   for x in range(size):
    block=rgb[math.ceil(y*im.height/size):math.ceil((y+1)*im.height/size),math.ceil(x*im.width/size):math.ceil((x+1)*im.width/size)]
    values.extend(np.floor(block.mean(axis=(0,1))+0.5).astype(int).tolist())
  return values
 return {'sha256':hashlib.sha256(p.read_bytes()).hexdigest(),'pixelHash':hashlib.sha256(im.tobytes()).hexdigest(),'width':im.width,'height':im.height,'preview':sample(16),'detail':sample(32)}
game={p.stem:fingerprint(p) for p in (root/'game').glob('*.png') if p.stem!='0'}
catalog={p.name:fingerprint(p) for p in (root/'catalog').glob('*.png')}
verified={}
for key,id in json.loads(pairs.read_text()).items():
 verified[key]={'id':id,'method':'reviewed-image','catalogHash':catalog[key]['sha256'],'gameHash':game[str(id)]['sha256']}
d={'schema':1,'updatedAt':datetime.now(timezone.utc).isoformat(),'checkedAt':0,'gameSource':'https://raw.githubusercontent.com/WatWowMap/wwm-uicons/main/background/','catalogSource':'https://pogotrades.com/images/BgImage/','game':game,'catalog':catalog,'verified':verified}
out.write_text(json.dumps(d,separators=(',',':')));print('game',len(game),'catalog',len(catalog),'reviewed',len(verified))
