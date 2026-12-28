import {cp, mkdir, rm, writeFile} from 'node:fs/promises';
import {prepareAsr} from './prepare-asr.mjs';
import {prepareReview} from './prepare-review.mjs';
const asr = await prepareAsr(), review = await prepareReview();
await rm('.cloudflare-assets',{recursive:true,force:true});
await mkdir('.cloudflare-assets',{recursive:true});
await cp('public','.cloudflare-assets',{recursive:true});
await cp('glossary.js','.cloudflare-assets/glossary.js');
await cp(asr,'.cloudflare-assets/asr',{recursive:true});
if(review) await cp(review,'.cloudflare-assets/review',{recursive:true});
else console.log('Second-look model not available: the site is built without it.');
// The two Cross-Origin headers allow the second look to use several cores; every resource comes from this site.
await writeFile('.cloudflare-assets/_headers','/*\n  Referrer-Policy: no-referrer\n  X-Content-Type-Options: nosniff\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n/asr/v/*\n  Cache-Control: public, max-age=31536000, immutable\n/review/v/*\n  Cache-Control: public, max-age=31536000, immutable\n');
console.log('Cloudflare static assets prepared.');
