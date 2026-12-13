"""Build deterministic H.264 fixtures or compare captured luma to the uncompressed reference."""
from pathlib import Path
import subprocess
import json
import sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

out=Path('.build/gpu-tune' if '--edges' in sys.argv else '.build/gpu-check')
out.mkdir(parents=True,exist_ok=True)
def make():
    rng=np.random.default_rng(41)
    y,x=np.mgrid[:720,:1280]
    value=42+54*(x/1280)+68*y/720+6*np.sin(x/39+y/29)+3*np.cos(y/8+x/26)
    rgb=np.stack([value*.87,value*1.13,value*1.29],axis=-1)
    scene=Image.fromarray(rgb.astype('uint8'))
    draw=ImageDraw.Draw(scene)
    for k,color in enumerate(['#547786','#324d61','#162f3c']):
        line=[(i, int(420+k*65+80*np.sin(i/145+k)+rng.normal(0,8))) for i in range(0,1281,8)]
        draw.polygon(line+[(1280,720),(0,720)],fill=color)
    for i in range(64):
        x=int(rng.uniform(0,1280))
        y=int(rng.uniform(550,730))
        w=int(rng.uniform(4,20))
        draw.polygon([(x-w,y),(x,y-5*w),(x+w,y)],fill='#0f232d')
    for i in range(9):
        x=550+72*i
        draw.line((x,625,x+99,335),fill='#edc865',width=3)
    for i in range(7):
        draw.ellipse((916+i*9,80+i*9,1150-i*9,314-i*9),outline='#dbe8ed',width=3)
    for i in range(4):
        draw.line((0,610+i*12,1280,405+i*12),fill='#b5c8d0',width=3)
    draw.rounded_rectangle((45,43,502,172),12,fill='#13222c')
    font=lambda size: ImageFont.truetype('C:/Windows/Fonts/segoeui.ttf',size)
    draw.text((64,51),'SECTOR  07   /   EAST',font=font(38),fill='#fdd653')
    draw.text((66,117),'Altitude  1,397 m     +    60 FPS',font=font(24),fill='white')
    scene.save(out/'reference.png')
    low=scene.resize((640,360),Image.Resampling.LANCZOS)
    low.save(out/'clean.png')
    for qp in [26,38]:
        path=out/f'qp{qp}.mp4'
        subprocess.run(['ffmpeg','-loglevel','error','-y','-i',out/'clean.png','-pix_fmt','yuv420p',
            '-c:v','libx264','-qp',str(qp),'-frames:v','1',path],check=True)
        subprocess.run(['ffmpeg','-loglevel','error','-y','-i',path,out/f'qp{qp}.png'],check=True)

def luma(name):
    return np.asarray(Image.open(out/(name+'.png')).convert('L'),dtype=float)
def measure():
    rows=[]
    for src in ['clean','qp26','qp38']:
        for scale in [1,2]:
            target=luma('reference' if scale==2 else 'clean')
            for file in sorted(out.glob(f'{src}-{scale}-*.png')):
                mode=file.stem.split('-')[-1]
                img=luma(file.stem)
                mse=np.mean((img-target)**2)
                score=10*np.log10(255**2/mse) if mse else None
                region=img[15*scale:155*scale,256*scale:440*scale]
                boundaries=np.abs(np.diff(region,axis=1))[:,8*scale-1::8*scale].mean()
                strokes=np.mean(np.abs(img[40*scale:80*scale,30*scale:240*scale]-target[40*scale:80*scale,30*scale:240*scale]))
                rows.append(dict(src=src,scale=scale,mode=mode,psnr=round(score,3) if score else None,
                    seam=round(boundaries,3),text=round(strokes,3)))
    (out/'scores.json').write_text(json.dumps(rows,indent=2),encoding='utf8')
    for r in rows:
        if r['src']=='qp38' or r['scale']==2 and r['mode'] in ['native','edge','combined','lanczos','ai']:
            print(*r.values())
if '--measure' in sys.argv: measure()
else: make()
