const HERE=new URL('.',import.meta.url).pathname,REPO=new URL('../../',import.meta.url).pathname,OUT=process.env.OUT??'/tmp';
import {writeFileSync} from 'node:fs';const D=await import(REPO+'web/aircraft/sr71-976.js');writeFileSync(HERE+'model.json',JSON.stringify({PLANES:D.PLANES,GAUGES:D.GAUGES,TOGGLES:D.TOGGLES,KNOBS:D.KNOBS,LAMPS:D.LAMPS,BUTTONS:D.BUTTONS,BREAKERS:D.BREAKERS,TEXTS:D.TEXTS}));
