// Validerer JSON-LD i index.html mot Googles krav for Product snippets og
// merchant listings, og mot produktdataene i src/constants.tsx.
// Kjør: npm run check:jsonld  (feil gir exit 1, advarsler gir exit 0)
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const rot = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://laagendalen-tommer.no';
const feil = [];
const advarsler = [];

const html = readFileSync(join(rot, 'index.html'), 'utf8');
const blokker = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
if (blokker.length === 0) feil.push('Fant ingen JSON-LD i index.html');

const noder = [];
for (const b of blokker) {
  let data;
  try {
    data = JSON.parse(b);
  } catch (e) {
    feil.push(`JSON-LD er ikke gyldig JSON: ${e.message}`);
    continue;
  }
  if (data['@context'] !== 'https://schema.org') feil.push(`@context er ${data['@context']}`);
  noder.push(...(data['@graph'] ?? [data]));
}

const ider = new Map(noder.filter((n) => n['@id']).map((n) => [n['@id'], n]));
for (const n of noder) if (n.offers?.['@id']) ider.set(n.offers['@id'], n.offers);

// Produktdata fra kildekoden (enkel regex, constants.tsx er en flat liste)
const kilde = readFileSync(join(rot, 'src/constants.tsx'), 'utf8');
const produkter = [...kilde.matchAll(/name:\s*'([^']+)'[\s\S]*?price:\s*(\d+)[\s\S]*?imageUrl:\s*'([^']+)'/g)].map((m) => ({
  name: m[1],
  price: m[2],
  imageUrl: m[3],
}));

const bildeformat = (fil) => {
  const b = readFileSync(fil);
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b.subarray(1, 4).toString() === 'PNG') return 'png';
  if (b.subarray(8, 12).toString() === 'WEBP') return 'webp';
  return 'ukjent';
};

const sjekkBilde = (url, hvem) => {
  if (!url?.startsWith(`${SITE}/`)) {
    advarsler.push(`${hvem}: image peker ikke til ${SITE} (${url})`);
    return;
  }
  const fil = join(rot, 'public', url.slice(SITE.length));
  if (!existsSync(fil)) return feil.push(`${hvem}: bildet finnes ikke i public/ (${url})`);
  const ext = fil.split('.').pop().replace('jpeg', 'jpg');
  const faktisk = bildeformat(fil);
  if (ext !== faktisk) feil.push(`${hvem}: filendelsen .${ext} passer ikke med innholdet (${faktisk}), feil Content-Type`);
};

const produktnoder = noder.filter((n) => n['@type'] === 'Product');
if (produktnoder.length === 0) feil.push('Ingen Product-noder');

for (const p of produktnoder) {
  const hvem = `Product «${p.name ?? p['@id']}»`;
  if (!p.name) feil.push(`${hvem}: mangler name (påkrevd)`);
  if (!p.image) feil.push(`${hvem}: mangler image (påkrevd for merchant listings)`);
  else sjekkBilde(p.image, hvem);
  if (!p.description) advarsler.push(`${hvem}: mangler description`);
  if (!p.brand) advarsler.push(`${hvem}: mangler brand`);
  if (!p.sku && !p.gtin && !p.mpn) advarsler.push(`${hvem}: mangler sku/gtin/mpn (anbefalt)`);

  const o = p.offers;
  if (!o && !p.review && !p.aggregateRating) {
    feil.push(`${hvem}: trenger offers, review eller aggregateRating`);
    continue;
  }
  if (o) {
    if (o['@type'] !== 'Offer' && o['@type'] !== 'AggregateOffer') feil.push(`${hvem}: offers har @type ${o['@type']}`);
    if (o.price === undefined && !o.priceSpecification) feil.push(`${hvem}: offers mangler price (påkrevd)`);
    else if (!/^\d+(\.\d+)?$/.test(String(o.price))) feil.push(`${hvem}: price «${o.price}» er ikke et tall`);
    else if (Number(o.price) <= 0) feil.push(`${hvem}: price må være større enn 0`);
    if (!/^[A-Z]{3}$/.test(o.priceCurrency ?? '')) feil.push(`${hvem}: priceCurrency mangler eller er ikke ISO 4217`);
    if (!String(o.availability ?? '').startsWith('https://schema.org/')) advarsler.push(`${hvem}: availability mangler eller er ikke en schema.org-URL`);
    if (!o.url) advarsler.push(`${hvem}: offers.url mangler`);
    if (!o.shippingDetails) advarsler.push(`${hvem}: shippingDetails mangler (anbefalt for merchant listings)`);
    if (!o.hasMerchantReturnPolicy) advarsler.push(`${hvem}: hasMerchantReturnPolicy mangler (anbefalt for merchant listings)`);
    if (o.seller?.['@id'] && !ider.has(o.seller['@id'])) feil.push(`${hvem}: seller ${o.seller['@id']} finnes ikke i grafen`);
  }

  const kildeprodukt = produkter.find((k) => k.name === p.name);
  if (!kildeprodukt) feil.push(`${hvem}: finnes ikke i src/constants.tsx`);
  else {
    if (o && String(o.price) !== kildeprodukt.price) feil.push(`${hvem}: pris ${o.price} i JSON-LD, men ${kildeprodukt.price} på siden`);
    if (p.image !== `${SITE}${kildeprodukt.imageUrl}`) feil.push(`${hvem}: bildet er ulikt bildet på siden (${kildeprodukt.imageUrl})`);
  }
}

for (const k of produkter) {
  if (!produktnoder.some((p) => p.name === k.name)) feil.push(`«${k.name}» selges på siden, men mangler i JSON-LD`);
}

for (const n of noder) {
  for (const ref of n.makesOffer ?? []) {
    if (ref['@id'] && !ider.has(ref['@id'])) feil.push(`makesOffer peker til ${ref['@id']}, som ikke finnes`);
  }
}

const og = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1];
if (og) sjekkBilde(og, 'og:image');

if (produktnoder.length > 1) {
  advarsler.push(
    `${produktnoder.length} produkter på én side: Google viser normalt Product-rikresultater bare for sider om ett produkt. Egne produktsider trengs for full effekt.`,
  );
}

console.log(`JSON-LD: ${noder.length} noder, ${produktnoder.length} produkter, ${produkter.length} produkter i constants.tsx`);
for (const f of feil) console.log(`FEIL      ${f}`);
for (const a of advarsler) console.log(`ADVARSEL  ${a}`);
console.log(`${feil.length} feil, ${advarsler.length} advarsler`);
process.exit(feil.length ? 1 : 0);
