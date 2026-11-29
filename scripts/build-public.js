import { mkdir, copyFile } from 'node:fs/promises';
import { publicAssets } from '../public-assets.js';
await mkdir('dist/media',{recursive:true});
await Promise.all(publicAssets.map(file => copyFile(file,'dist/'+file)));
