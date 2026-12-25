import { getDb, J } from './db.js';
import { menu } from './core.js';
import { ALLERGENS, DIETS } from './seed.js';
import { makePricer } from './pricing.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LANGS = ['mk', 'sq', 'en'];
const T = {
  mk: { menu: 'Мени', about: 'За нас', hours: 'Работно време', contact: 'Контакт', find: 'Локација', allergens: 'Алергени',
    reserve: 'Резервирај маса', call: 'Јави се', privacy: 'Приватност', allergenNote: 'Ако имате алергија, кажете му на келнерот. Ознаките се според 14-те алергени од ЕУ.',
    cookies: 'Оваа страница не користи колачиња за следење.', den: 'ден.', directions: 'Насоки',
    fName: 'Име и презиме', fPhone: 'Телефон', fEmail: 'Е-пошта (опционално)', fDate: 'Датум и време', fGuests: 'Број на гости', fEvent: 'Повод (роденден, настан…)', fNote: 'Забелешка', fConsent: 'Се согласувам моите податоци да се користат само за оваа резервација', fSend: 'Испрати барање', fOk: 'Ви благодариме! Ќе ви се јавиме за потврда.', fErr: 'Нешто не е во ред. Проверете ги полињата или јавете ни се.' },
  sq: { menu: 'Menyja', about: 'Rreth nesh', hours: 'Orari', contact: 'Kontakt', find: 'Vendndodhja', allergens: 'Alergjenët',
    reserve: 'Rezervo tavolinë', call: 'Na telefononi', privacy: 'Privatësia', allergenNote: 'Nëse keni alergji, tregojini kamarierit. Shenjat sipas 14 alergjenëve të BE-së.',
    cookies: 'Kjo faqe nuk përdor cookies për gjurmim.', den: 'den.', directions: 'Udhëzime',
    fName: 'Emri dhe mbiemri', fPhone: 'Telefoni', fEmail: 'Email (opsionale)', fDate: 'Data dhe ora', fGuests: 'Numri i mysafirëve', fEvent: 'Rasti (ditëlindje, ngjarje…)', fNote: 'Shënim', fConsent: 'Pajtohem që të dhënat e mia të përdoren vetëm për këtë rezervim', fSend: 'Dërgo kërkesën', fOk: 'Faleminderit! Do t’ju kontaktojmë për konfirmim.', fErr: 'Diçka nuk shkoi. Kontrolloni fushat ose na telefononi.' },
  en: { menu: 'Menu', about: 'About', hours: 'Opening hours', contact: 'Contact', find: 'Find us', allergens: 'Allergens',
    reserve: 'Book a table', call: 'Call us', privacy: 'Privacy', allergenNote: 'If you have an allergy, please tell your server. Labels follow the 14 EU allergens.',
    cookies: 'This site uses no tracking cookies.', den: 'MKD', directions: 'Directions',
    fName: 'Full name', fPhone: 'Phone', fEmail: 'E-mail (optional)', fDate: 'Date and time', fGuests: 'Guests', fEvent: 'Occasion (birthday, event…)', fNote: 'Note', fConsent: 'I agree that my details are used only for this booking', fSend: 'Send request', fOk: 'Thank you! We will call you to confirm.', fErr: 'Something went wrong. Check the fields or call us.' },
};

export function pickLang(url, req) {
  const q = url.searchParams.get('lang');
  if (LANGS.includes(q)) return q;
  const al = String(req.headers['accept-language'] || '').toLowerCase();
  for (const part of al.split(',')) { const code = part.trim().slice(0, 2); if (LANGS.includes(code)) return code; }
  return 'mk';
}

function shell({ lang, title, desc, body, venue, ld, canonical }) {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">
${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ''}
${LANGS.map((l) => `<link rel="alternate" hreflang="${l}" href="?lang=${l}">`).join('')}
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:type" content="restaurant">
<meta name="theme-color" content="#1e2a22"><link rel="icon" href="/static/icon.svg">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;600;700&family=Fraunces:ital,opsz,wght@0,9..144,600;0,9..144,700;1,9..144,500&display=swap" rel="stylesheet">
${ld ? `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>` : ''}
<style>
:root{--bg:#f6f1e9;--ink:#1e2a22;--muted:#6b6f66;--card:#fffdf9;--line:#e5dccd;--accent:#c2532b;--accent2:#1e2a22;--display:'Fraunces',Georgia,serif}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;font:16px/1.6 'Manrope',system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased;background:var(--bg);color:var(--ink)}
a{color:inherit}header{position:sticky;top:0;z-index:5;background:rgba(250,247,242,.94);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
.wrap{max-width:960px;margin:0 auto;padding:0 16px}nav{display:flex;align-items:center;gap:14px;height:56px;overflow-x:auto;white-space:nowrap}
nav .brand{font-weight:800;letter-spacing:.02em;margin-right:auto;text-decoration:none}nav a{text-decoration:none;font-size:15px;color:var(--muted)}
nav .lang a{padding:2px 6px;border-radius:6px}nav .lang a.on{background:var(--ink);color:#fff}
.hero{position:relative;overflow:hidden;padding:72px 0 56px;background:radial-gradient(1200px 500px at 85% -10%,rgba(194,83,43,.45),transparent 60%),linear-gradient(160deg,#18221c,#2c3b31);color:#f6f1e8}
.hero::after{content:'';position:absolute;inset:0;opacity:.07;pointer-events:none;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence baseFrequency='.9' numOctaves='3'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)'/%3E%3C/svg%3E")}
.marquee{overflow:hidden;white-space:nowrap;border-bottom:1px solid var(--line);background:var(--card)}.marquee div{display:inline-block;padding:12px 0;animation:mq 28s linear infinite;font:italic 500 18px var(--display)}.marquee span{margin:0 28px;color:var(--accent)}@keyframes mq{to{transform:translateX(-50%)}}@media (prefers-reduced-motion:reduce){.marquee div{animation:none}}
.hero h1{font:700 clamp(44px,10vw,92px)/.95 var(--display);margin:0 0 18px;letter-spacing:-.03em}.hero h1 em{font-style:italic;font-weight:500;color:#f0b49a}.hero p{max-width:560px;color:#d9d3c7;margin:0 0 22px}
.btn{display:inline-block;padding:14px 22px;border-radius:999px;transition:transform .15s;background:var(--accent);color:#fff;text-decoration:none;font-weight:600;margin:0 8px 8px 0}
.btn.ghost{background:transparent;border:1px solid #f6f1e8}
section{padding:56px 0;border-bottom:1px solid var(--line)}h2{font:700 clamp(30px,5vw,44px)/1.05 var(--display);margin:0 0 22px;letter-spacing:-.02em}
.cats{display:flex;gap:8px;overflow-x:auto;padding-bottom:6px;margin-bottom:12px}.cats a{flex:none;padding:6px 12px;border:1px solid var(--line);border-radius:999px;text-decoration:none;font-size:14px;background:var(--card)}
h3{font:700 22px var(--display);margin:30px 0 8px;color:var(--accent)}.item{display:flex;gap:12px;padding:12px 0;border-bottom:1px dashed var(--line)}
.item .n{font-weight:600}.item .d{color:var(--muted);font-size:14px}.item .p{margin-left:auto;font-weight:700;white-space:nowrap}
.tags{font-size:13px;color:var(--muted)}.na{opacity:.45}
.grid{display:grid;gap:20px;grid-template-columns:1fr}@media(min-width:720px){.grid{grid-template-columns:1fr 1fr}}
table.h{border-collapse:collapse}table.h td{padding:4px 16px 4px 0}
iframe{width:100%;height:280px;border:0;border-radius:12px}
form label{display:flex;flex-direction:column;gap:4px;font-size:14px;color:var(--muted)}form input{font:inherit;padding:10px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--ink)}footer{padding:28px 0 40px;color:var(--muted);font-size:14px}
.note{font-size:14px;color:var(--muted);background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px}
</style></head><body>
<header><div class="wrap"><nav><a class="brand" href="/?lang=${lang}">${esc(venue.name)}</a>
<a href="/?lang=${lang}#menu">${T[lang].menu}</a><a href="/?lang=${lang}#contact">${T[lang].contact}</a>
<span class="lang">${LANGS.map((l) => `<a href="?lang=${l}" class="${l === lang ? 'on' : ''}">${l.toUpperCase()}</a>`).join('')}</span></nav></div></header>
${body}
<footer><div class="wrap">© ${new Date().getFullYear()} ${esc(venue.name)} · <a href="/privacy?lang=${lang}">${T[lang].privacy}</a> · ${T[lang].cookies}</div></footer>
</body></html>`;
}

export function venueRow(venueId = null) {
  const v = venueId ? getDb().prepare('SELECT * FROM venues WHERE id = ?').get(venueId) : getDb().prepare('SELECT * FROM venues ORDER BY id LIMIT 1').get();
  return v ? { ...v, info: J(v.info, {}) } : null;
}

export function homePage({ lang, baseUrl }) {
  const venue = venueRow();
  const t = T[lang];
  const info = venue.info;
  const { categories, items } = menu(venue.id);
  const name = (o) => o?.[lang] || o?.mk || o?.en || '';
  const pricer = makePricer(venue.id, { channel: 'dine' });
  const price = (p) => `${p} ${t.den}`;
  const catsWithItems = categories.filter((c) => items.some((i) => i.categoryId === c.id));

  const menuHtml = catsWithItems.map((c) => `<h3 id="c${c.id}">${esc(name(c.name))}</h3>` + items.filter((i) => i.categoryId === c.id).map((i) => {
    const tags = [...i.diets.map((d) => DIETS[d] && `${DIETS[d].icon} ${DIETS[d][lang]}`), ...i.allergens.map((a) => ALLERGENS[a] && ALLERGENS[a][lang])].filter(Boolean);
    return `<div class="item${i.available ? '' : ' na'}"><div><div class="n">${esc(name(i.name))}</div>${name(i.descr) ? `<div class="d">${esc(name(i.descr))}</div>` : ''}
${tags.length ? `<div class="tags">${esc(tags.join(' · '))}</div>` : ''}</div><div class="p">${(() => { const pr = pricer(i); return pr.price < i.price ? `<s style="color:var(--muted);font-weight:400">${i.price}</s> ${price(pr.price)}<div class="tags">${esc(pr.ruleName)}</div>` : price(i.price); })()}</div></div>`;
  }).join('')).join('');

  const hoursHtml = (info.hours || []).map(([d, h]) => `<tr><td>${esc(d)}</td><td><b>${esc(h)}</b></td></tr>`).join('');
  const map = info.lat && info.lng
    ? `<iframe loading="lazy" title="map" src="https://www.openstreetmap.org/export/embed.html?bbox=${info.lng - 0.004},${info.lat - 0.0025},${info.lng + 0.004},${info.lat + 0.0025}&marker=${info.lat},${info.lng}"></iframe>
<p><a href="https://www.google.com/maps/dir/?api=1&destination=${info.lat},${info.lng}" rel="noopener">${t.directions} →</a></p>` : '';
  const tel = String(info.phone || '').replace(/[^\d+]/g, '');

  const ld = {
    '@context': 'https://schema.org', '@type': 'Restaurant', name: venue.name, url: baseUrl, telephone: info.phone, email: info.email,
    address: { '@type': 'PostalAddress', streetAddress: info.address, addressCountry: 'MK' },
    geo: info.lat ? { '@type': 'GeoCoordinates', latitude: info.lat, longitude: info.lng } : undefined,
    servesCuisine: ['Macedonian', 'Café'], priceRange: '$$', currenciesAccepted: 'MKD', acceptsReservations: true,
    hasMenu: {
      '@type': 'Menu', hasMenuSection: catsWithItems.map((c) => ({
        '@type': 'MenuSection', name: name(c.name),
        hasMenuItem: items.filter((i) => i.categoryId === c.id).map((i) => ({
          '@type': 'MenuItem', name: name(i.name), description: name(i.descr) || undefined,
          offers: { '@type': 'Offer', price: i.price, priceCurrency: 'MKD' },
          suitableForDiet: i.diets.includes('vegan') ? 'https://schema.org/VeganDiet' : i.diets.includes('vegetarian') ? 'https://schema.org/VegetarianDiet' : undefined,
        })),
      })),
    },
  };

  const words = String(venue.name).split(' ');
  const title = words.length > 1 ? `${esc(words.slice(0, -1).join(' '))} <em>${esc(words.at(-1))}</em>` : esc(venue.name);
  const strip = [...(info.hours || []).map(([d, h]) => `${d} ${h}`), info.address].filter(Boolean).map(esc);
  const body = `<div class="hero"><div class="wrap"><h1>${title}</h1><p>${esc(name(info.about))}</p>
<a class="btn" href="#menu">${t.menu}</a><a class="btn ghost" href="#reserve">${t.reserve}</a></div></div>
${strip.length ? `<div class="marquee" aria-hidden="true"><div>${[...strip, ...strip, ...strip, ...strip].map((x) => `${x}<span>✦</span>`).join('')}</div></div>` : ''}
<section id="menu"><div class="wrap"><h2>${t.menu}</h2><div class="cats">${catsWithItems.map((c) => `<a href="#c${c.id}">${esc(name(c.name))}</a>`).join('')}</div>
${menuHtml}<p class="note">${t.allergenNote}</p></div></section>
<section id="reserve"><div class="wrap"><h2>${t.reserve}</h2>
<form id="rf" class="grid" style="max-width:720px" autocomplete="on">
<label>${t.fName}<input name="name" required maxlength="80" autocomplete="name"></label>
<label>${t.fPhone}<input name="phone" required inputmode="tel" autocomplete="tel"></label>
<label>${t.fDate}<input name="when" type="datetime-local" required></label>
<label>${t.fGuests}<input name="guests" type="number" min="1" max="200" value="2" required></label>
<label>${t.fEvent}<input name="eventName" maxlength="80"></label>
<label>${t.fEmail}<input name="email" type="email" autocomplete="email"></label>
<label style="grid-column:1/-1">${t.fNote}<input name="note" maxlength="300"></label>
<input name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
<label style="grid-column:1/-1;display:flex;gap:8px;align-items:flex-start"><input type="checkbox" name="consent" required style="width:auto;margin-top:4px"> <span>${t.fConsent} (<a href="/privacy?lang=${lang}">${t.privacy}</a>)</span></label>
<div style="grid-column:1/-1"><button class="btn" type="submit" style="border:0;cursor:pointer">${t.fSend}</button> <span id="rfm"></span></div></form>
<script>document.getElementById('rf').addEventListener('submit', async (e) => {
  e.preventDefault(); const f = new FormData(e.target); const m = document.getElementById('rfm');
  const body = Object.fromEntries(f); body.startsAt = new Date(body.when).getTime(); body.guests = Number(body.guests); body.consent = !!body.consent;
  const r = await fetch('/api/public/reservations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  if (r && r.ok) { e.target.reset(); m.textContent = ${JSON.stringify(t.fOk)}; } else m.textContent = ${JSON.stringify(t.fErr)};
});</script></div></section>
<section id="contact"><div class="wrap grid"><div><h2>${t.hours}</h2><table class="h">${hoursHtml}</table>
<h2 style="margin-top:28px">${t.contact}</h2><p>${esc(info.address)}<br>${tel ? `<a href="tel:${esc(tel)}">${esc(info.phone)}</a><br>` : ''}${info.email ? `<a href="mailto:${esc(info.email)}">${esc(info.email)}</a>` : ''}
${info.instagram ? `<br><a href="https://instagram.com/${esc(info.instagram)}" rel="noopener">Instagram @${esc(info.instagram)}</a>` : ''}</p></div>
<div><h2>${t.find}</h2>${map}</div></div></section>`;
  return shell({ lang, title: `${venue.name} · ${t.menu}`, desc: name(info.about), body, venue, ld, canonical: baseUrl ? `${baseUrl}/` : null });
}

export function privacyPage({ lang }) {
  const venue = venueRow();
  const text = {
    mk: `<p><b>${esc(venue.name)}</b> е одговорен за обработка на податоците. Оваа веб-страница не поставува колачиња за следење и не користи аналитика.</p>
<p><b>Нарачка преку QR код:</b> не собираме име, телефон ни е-пошта. Се зачувуваат само масата, нарачаните артикли и времето, за потребите на сметката и сметководството.</p>
<p><b>Резервации:</b> име и телефон се користат само за резервацијата и се бришат по истекот на рокот за чување.</p>
<p><b>Плаќање со картичка:</b> податоците од картичката ги обработува исклучиво платниот провајдер; ние не ги гледаме ниту чуваме.</p>
<p>За прашања и барања (увид, бришење) контактирајте не на ${esc(venue.info.email || venue.info.phone)}.</p>`,
    sq: `<p><b>${esc(venue.name)}</b> është kontrollues i të dhënave. Kjo faqe nuk vendos cookies për gjurmim dhe nuk përdor analitikë.</p>
<p><b>Porosia me kod QR:</b> nuk mbledhim emër, telefon apo email. Ruhen vetëm tavolina, artikujt e porositur dhe koha, për faturën dhe kontabilitetin.</p>
<p><b>Rezervimet:</b> emri dhe telefoni përdoren vetëm për rezervimin dhe fshihen pas afatit të ruajtjes.</p>
<p><b>Pagesa me kartë:</b> të dhënat e kartës i përpunon vetëm ofruesi i pagesave; ne nuk i shohim dhe nuk i ruajmë.</p>
<p>Për pyetje dhe kërkesa (qasje, fshirje) na kontaktoni në ${esc(venue.info.email || venue.info.phone)}.</p>`,
    en: `<p><b>${esc(venue.name)}</b> is the data controller. This website sets no tracking cookies and uses no analytics.</p>
<p><b>QR ordering:</b> we collect no name, phone or email. Only the table, ordered items and time are stored, for the bill and accounting.</p>
<p><b>Reservations:</b> name and phone are used only for the booking and deleted after the retention period.</p>
<p><b>Card payments:</b> card data is handled solely by the payment provider; we never see or store it.</p>
<p>For questions and requests (access, deletion) contact us at ${esc(venue.info.email || venue.info.phone)}.</p>`,
  };
  const body = `<section><div class="wrap"><h2>${T[lang].privacy}</h2>${text[lang]}</div></section>`;
  return shell({ lang, title: `${T[lang].privacy} · ${venue.name}`, desc: T[lang].privacy, body, venue });
}
