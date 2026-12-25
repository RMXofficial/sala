import { randomBytes } from 'node:crypto';
import { getDb, tx } from './db.js';
import { hashPin } from './auth.js';
import * as inv from './inventory.js';

// EU Regulation 1169/2011 Annex II: the 14 allergens that must be declared.
export const ALLERGENS = {
  gluten: { mk: 'Глутен', sq: 'Gluten', en: 'Gluten', icon: '🌾' },
  crustaceans: { mk: 'Ракови', sq: 'Krustace', en: 'Crustaceans', icon: '🦐' },
  eggs: { mk: 'Јајца', sq: 'Vezë', en: 'Eggs', icon: '🥚' },
  fish: { mk: 'Риба', sq: 'Peshk', en: 'Fish', icon: '🐟' },
  peanuts: { mk: 'Кикиритки', sq: 'Kikirikë', en: 'Peanuts', icon: '🥜' },
  soy: { mk: 'Соја', sq: 'Soje', en: 'Soy', icon: '🫘' },
  milk: { mk: 'Млеко', sq: 'Qumësht', en: 'Milk', icon: '🥛' },
  nuts: { mk: 'Јатки', sq: 'Arra', en: 'Tree nuts', icon: '🌰' },
  celery: { mk: 'Целер', sq: 'Selino', en: 'Celery', icon: '🥬' },
  mustard: { mk: 'Сенф', sq: 'Mustardë', en: 'Mustard', icon: '🟡' },
  sesame: { mk: 'Сусам', sq: 'Susam', en: 'Sesame', icon: '⚪' },
  sulphites: { mk: 'Сулфити', sq: 'Sulfite', en: 'Sulphites', icon: '🍷' },
  lupin: { mk: 'Лупина', sq: 'Lupinë', en: 'Lupin', icon: '🌼' },
  molluscs: { mk: 'Мекотели', sq: 'Molusqe', en: 'Molluscs', icon: '🦪' },
};
export const DIETS = {
  vegetarian: { mk: 'Вегетаријанско', sq: 'Vegjetariane', en: 'Vegetarian', icon: '🥗' },
  vegan: { mk: 'Веганско', sq: 'Vegane', en: 'Vegan', icon: '🌱' },
  glutenfree: { mk: 'Без глутен', sq: 'Pa gluten', en: 'Gluten-free', icon: '🚫🌾' },
  spicy: { mk: 'Луто', sq: 'Pikante', en: 'Spicy', icon: '🌶️' },
};

const L = (mk, sq, en) => JSON.stringify({ mk, sq, en });

/** Create the first venue. Demo mode adds a menu, tables and one user per role. Returns true if it created anything. */
export function ensureVenue({ demo, ownerPhone, ownerPin, venueName }) {
  const db = getDb();
  if (db.prepare('SELECT COUNT(*) AS n FROM venues').get().n) return false;
  tx(() => {
    const info = {
      address: 'ул. Пример 1, Скопје', phone: '+389 2 000 0000', email: 'info@example.com', instagram: '',
      lat: 41.9961, lng: 21.4316,
      hours: [['Пон–Пет', '07:30–24:00'], ['Сабота', '08:00–01:00'], ['Недела', '09:00–23:00']],
      about: {
        mk: 'Кафе и кујна во центарот на градот. Свежо печено кафе, домашни јадења и тераса со поглед на плоштадот.',
        sq: 'Kafe dhe kuzhinë në qendër të qytetit. Kafe e pjekur fllad, gatime shtëpie dhe tarracë me pamje nga sheshi.',
        en: 'Café and kitchen in the city centre. Freshly roasted coffee, home-style dishes and a terrace overlooking the square.',
      },
      vatRates: [18, 10, 5],
    };
    const v = db.prepare('INSERT INTO venues (name, slug, info) VALUES (?,?,?)').run(venueName || 'Кафе Сала', 'sala', JSON.stringify(info));
    const venueId = Number(v.lastInsertRowid);
    const st = db.prepare('INSERT INTO stations (venue_id, code, name, late_minutes) VALUES (?,?,?,?)');
    const bar = Number(st.run(venueId, 'bar', 'Шанк', 6).lastInsertRowid);
    const kitchen = Number(st.run(venueId, 'kitchen', 'Кујна', 18).lastInsertRowid);
    const now = Date.now();
    const user = db.prepare('INSERT INTO users (venue_id, name, phone, role, pin_hash, created_at) VALUES (?,?,?,?,?,?)');
    user.run(venueId, 'Сопственик', ownerPhone, 'owner', hashPin(ownerPin), now);
    if (!demo) return;

    user.run(venueId, 'Марија (менаџер)', '070000002', 'manager', hashPin('2222'), now);
    user.run(venueId, 'Стефан', '070000003', 'waiter', hashPin('3333'), now);
    user.run(venueId, 'Ана', '070000004', 'waiter', hashPin('4444'), now);
    user.run(venueId, 'Шанк', '070000005', 'bar', hashPin('5555'), now);
    user.run(venueId, 'Кујна', '070000006', 'kitchen', hashPin('6666'), now);

    const tb = db.prepare('INSERT INTO tables (venue_id, label, seats, zone, x, y, w, h, shape, qr_nonce) VALUES (?,?,?,?,?,?,?,?,?,?)');
    const nonce = () => randomBytes(6).toString('base64url');
    for (let i = 0; i < 8; i++) tb.run(venueId, String(i + 1), i % 3 === 0 ? 6 : 4, 'Сала', 40 + (i % 4) * 150, 50 + Math.floor(i / 4) * 150, i % 3 === 0 ? 120 : 90, 90, i % 2 ? 'round' : 'rect', nonce());
    for (let i = 0; i < 4; i++) tb.run(venueId, `T${i + 1}`, 2, 'Тераса', 40 + i * 130, 390, 80, 80, 'round', nonce());

    const cat = db.prepare('INSERT INTO categories (venue_id, name, sort) VALUES (?,?,?)');
    const c = {
      coffee: Number(cat.run(venueId, L('Кафе', 'Kafe', 'Coffee'), 1).lastInsertRowid),
      soft: Number(cat.run(venueId, L('Сокови', 'Lëngje', 'Soft drinks'), 2).lastInsertRowid),
      beer: Number(cat.run(venueId, L('Пиво и вино', 'Birrë dhe verë', 'Beer & wine'), 3).lastInsertRowid),
      breakfast: Number(cat.run(venueId, L('Појадок', 'Mëngjes', 'Breakfast'), 4).lastInsertRowid),
      salad: Number(cat.run(venueId, L('Салати', 'Sallata', 'Salads'), 5).lastInsertRowid),
      main: Number(cat.run(venueId, L('Главни јадења', 'Pjata kryesore', 'Mains'), 6).lastInsertRowid),
      dessert: Number(cat.run(venueId, L('Десерти', 'Ëmbëlsira', 'Desserts'), 7).lastInsertRowid),
    };
    const sugar = [
      { id: 'nosugar', name: { mk: 'Без шеќер', sq: 'Pa sheqer', en: 'No sugar' }, price: 0 },
      { id: 'oatmilk', name: { mk: 'Овесно млеко', sq: 'Qumësht tërshëre', en: 'Oat milk' }, price: 30 },
      { id: 'extrashot', name: { mk: 'Дополнителен шот', sq: 'Shot shtesë', en: 'Extra shot' }, price: 40 },
    ];
    const noOnion = { id: 'noonion', name: { mk: 'Без кромид', sq: 'Pa qepë', en: 'No onion' }, price: 0 };
    const noGarlic = { id: 'nogarlic', name: { mk: 'Без лук', sq: 'Pa hudhër', en: 'No garlic' }, price: 0 };
    const cheese = { id: 'xcheese', name: { mk: 'Дополнително сирење', sq: 'Djathë shtesë', en: 'Extra cheese' }, price: 60 };
    const ice = { id: 'noice', name: { mk: 'Без мраз', sq: 'Pa akull', en: 'No ice' }, price: 0 };
    const item = db.prepare(`INSERT INTO items (venue_id, category_id, name, descr, price, vat, station_id, allergens, diets, modifiers, prep_minutes, sort, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const add = (cat, name, descr, price, vat, station, allergens, diets, mods, prep, sort) =>
      item.run(venueId, cat, name, descr, price, vat, station, JSON.stringify(allergens), JSON.stringify(diets), JSON.stringify(mods), prep, sort, now);
    add(c.coffee, L('Еспресо', 'Espresso', 'Espresso'), L('Двоен шот од свежо печено зрно', 'Shot i dyfishtë nga kokrra të pjekura', 'Double shot of freshly roasted beans'), 70, 10, bar, [], ['vegan'], sugar.slice(0, 1).concat(sugar[2]), 2, 1);
    add(c.coffee, L('Макијато', 'Makiato', 'Macchiato'), L('Еспресо со млечна пена', 'Espresso me shkumë qumështi', 'Espresso with milk foam'), 80, 10, bar, ['milk'], ['vegetarian'], sugar, 2, 2);
    add(c.coffee, L('Капучино', 'Kapuçino', 'Cappuccino'), '{}', 110, 10, bar, ['milk'], ['vegetarian'], sugar, 3, 3);
    add(c.coffee, L('Фреди еспресо', 'Freddo espresso', 'Freddo espresso'), L('Ладно, со мраз', 'I ftohtë, me akull', 'Iced, shaken'), 120, 10, bar, [], ['vegan'], [sugar[0], sugar[2], ice], 3, 4);
    add(c.soft, L('Кока-Кола 0,25 л', 'Coca-Cola 0,25 l', 'Coca-Cola 0.25 l'), '{}', 100, 18, bar, [], ['vegan'], [ice], 1, 1);
    add(c.soft, L('Цеден портокал', 'Portokall i shtrydhur', 'Fresh orange juice'), L('Цедено на лице место', 'I shtrydhur në vend', 'Squeezed to order'), 160, 10, bar, [], ['vegan', 'glutenfree'], [ice], 3, 2);
    add(c.soft, L('Минерална вода', 'Ujë mineral', 'Sparkling water'), '{}', 80, 18, bar, [], ['vegan'], [], 1, 3);
    add(c.beer, L('Скопско 0,5 л', 'Skopsko 0,5 l', 'Skopsko 0.5 l'), L('Точено', 'E derdhur', 'Draught'), 150, 18, bar, ['gluten'], ['vegan'], [], 1, 1);
    add(c.beer, L('Вранец, чаша', 'Vranec, gotë', 'Vranec, glass'), L('Македонско црвено вино', 'Verë e kuqe maqedonase', 'Macedonian red wine'), 180, 18, bar, ['sulphites'], ['vegan'], [], 1, 2);
    add(c.breakfast, L('Омлет со сирење', 'Omëletë me djathë', 'Cheese omelette'), L('Три јајца, бело сирење, леб', 'Tre vezë, djathë i bardhë, bukë', 'Three eggs, white cheese, bread'), 220, 10, kitchen, ['eggs', 'milk', 'gluten'], ['vegetarian'], [cheese, noOnion], 10, 1);
    add(c.breakfast, L('Тост сендвич', 'Tost sanduiç', 'Toasted sandwich'), L('Шунка, кашкавал', 'Proshutë, kaçkavall', 'Ham and cheese'), 180, 10, kitchen, ['gluten', 'milk', 'mustard'], [], [cheese], 7, 2);
    add(c.salad, L('Шопска салата', 'Sallatë shope', 'Shopska salad'), L('Домат, краставица, пиперка, сирење', 'Domate, kastravec, spec, djathë', 'Tomato, cucumber, pepper, white cheese'), 190, 10, kitchen, ['milk'], ['vegetarian', 'glutenfree'], [noOnion], 6, 1);
    add(c.salad, L('Цезар салата', 'Sallatë Cezar', 'Caesar salad'), L('Пилешко, крутони, пармезан', 'Pulë, krutona, parmixhan', 'Chicken, croutons, parmesan'), 290, 10, kitchen, ['gluten', 'eggs', 'milk', 'fish', 'mustard'], [], [noGarlic], 9, 2);
    add(c.main, L('Тавче гравче', 'Tavçe gravçe', 'Baked beans (tavče gravče)'), L('Традиционално, печено во тава', 'Tradicionale, e pjekur në tavë', 'Traditional, oven-baked in clay'), 240, 10, kitchen, ['celery'], ['vegan', 'spicy'], [noOnion], 12, 1);
    add(c.main, L('Пилешко филе на скара', 'Fileto pule në skarë', 'Grilled chicken breast'), L('Со печен компир и сос', 'Me patate të pjekura dhe salcë', 'With roast potatoes and sauce'), 390, 10, kitchen, ['milk'], ['glutenfree'], [noGarlic], 18, 2);
    add(c.main, L('Пастрмка на скара', 'Troftë në skarë', 'Grilled trout'), L('Охридска пастрмка, блитва', 'Troftë, pazi', 'Trout with Swiss chard'), 520, 10, kitchen, ['fish'], ['glutenfree'], [noGarlic], 20, 3);
    add(c.main, L('Пица Капричиоза', 'Pica Kapriçoza', 'Pizza Capricciosa'), L('Шунка, печурки, кашкавал', 'Proshutë, kërpudha, kaçkavall', 'Ham, mushrooms, cheese'), 380, 10, kitchen, ['gluten', 'milk'], [], [cheese, noGarlic], 15, 4);
    add(c.dessert, L('Тулумба', 'Tullumba', 'Tulumba'), L('Со сируп', 'Me shurup', 'With syrup'), 120, 10, kitchen, ['gluten', 'eggs'], ['vegetarian'], [], 3, 1);
    add(c.dessert, L('Палачинка со нутела', 'Palaçinkë me nutella', 'Nutella crêpe'), '{}', 160, 10, kitchen, ['gluten', 'eggs', 'milk', 'nuts'], ['vegetarian'], [], 8, 2);
  });
  return true;
}

// ---------- demo data for Phase 2: warehouse, recipes, suppliers, staff profiles and 4 weeks of history ----------
export function ensureDemoPhase2() {
  const db = getDb();
  const venue = db.prepare('SELECT id FROM venues ORDER BY id LIMIT 1').get();
  if (!venue || db.prepare('SELECT COUNT(*) AS n FROM ingredients WHERE venue_id = ?').get(venue.id).n) return false;
  const v = venue.id;
  const loc = Object.fromEntries(db.prepare('SELECT code, id FROM stock_locations WHERE venue_id = ?').all(v).map((r) => [r.code, r.id]));
  const now = Date.now();
  let rnd = 42;
  const rand = () => { rnd = (rnd * 1103515245 + 12345) % 2147483648; return rnd / 2147483648; };
  tx(() => {
    const sup = db.prepare('INSERT INTO suppliers (venue_id, name, contact, phone, email, lead_days, order_cutoff) VALUES (?,?,?,?,?,?,?)');
    const s1 = Number(sup.run(v, 'Демо Пијалаци', 'Горан', '070000101', 'naracki@example.com', 1, 'утре до 10 часот').lastInsertRowid);
    const s2 = Number(sup.run(v, 'Демо Кафе Увоз', 'Елена', '070000102', 'cafe@example.com', 2, null).lastInsertRowid);
    const s3 = Number(sup.run(v, 'Демо Зеленчук', 'Петре', '070000103', null, 1, 'утре до 9 часот').lastInsertRowid);
    const s4 = Number(sup.run(v, 'Демо Месара', 'Арбен', '070000104', null, 1, null).lastInsertRowid);
    const ing = db.prepare('INSERT INTO ingredients (venue_id, name, unit, pack_size, pack_name, supplier_id, min_stock, cost, vat, prepared, yield_qty) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    const I = {};
    const add = (key, name, unit, pack, packName, sup, min, cost, vat = 18, prepared = 0, yieldQty = null) => (I[key] = Number(ing.run(v, name, unit, pack, packName, sup, min, cost, vat, prepared, yieldQty).lastInsertRowid));
    add('coffee', 'Кафе зрно', 'kg', 1, 'пакување', s2, 3, 1150, 18);
    add('milk', 'Млеко 2,8%', 'l', 12, 'кутија', s3, 10, 55, 10);
    add('oat', 'Овесно млеко', 'l', 6, 'кутија', s2, 2, 160, 18);
    add('cola', 'Coca-Cola 0,25 л', 'pc', 24, 'гајба', s1, 24, 38, 18);
    add('water', 'Минерална вода 0,25 л', 'pc', 24, 'гајба', s1, 24, 22, 18);
    add('beer', 'Скопско (буре 30 л)', 'l', 30, 'буре', s1, 30, 95, 18);
    add('wine', 'Вранец (шише 0,75 л)', 'l', 4.5, 'кутија', s1, 3, 420, 18);
    add('orange', 'Портокали', 'kg', 10, 'гајба', s3, 8, 75, 10);
    add('eggs', 'Јајца', 'pc', 30, 'плато', s3, 30, 9, 10);
    add('cheese', 'Бело сирење', 'kg', null, null, s3, 3, 380, 10);
    add('kashkaval', 'Кашкавал', 'kg', null, null, s3, 2, 520, 10);
    add('bread', 'Леб', 'pc', null, null, s3, 10, 35, 10);
    add('ham', 'Шунка', 'kg', null, null, s4, 1, 650, 10);
    add('tomato', 'Домати', 'kg', 10, 'гајба', s3, 5, 70, 10);
    add('cucumber', 'Краставици', 'kg', null, null, s3, 3, 50, 10);
    add('pepper', 'Пиперки', 'kg', null, null, s3, 3, 80, 10);
    add('chicken', 'Пилешко филе', 'kg', null, null, s4, 5, 360, 10);
    add('potato', 'Компир', 'kg', 25, 'вреќа', s3, 10, 35, 10);
    add('trout', 'Пастрмка', 'kg', null, null, s4, 3, 650, 10);
    add('beans', 'Грав тетовец', 'kg', null, null, s3, 5, 180, 10);
    add('flour', 'Брашно тип 500', 'kg', 25, 'вреќа', s3, 10, 38, 10);
    add('mushroom', 'Печурки', 'kg', null, null, s3, 1, 260, 10);
    add('dough', 'Тесто за пица (полупроизвод)', 'pc', null, null, null, 10, 0, 10, 1, 10);
    const rec = db.prepare('INSERT INTO recipes (venue_id, owner_type, owner_id, ingredient_id, qty, loss_pct) VALUES (?,?,?,?,?,?)');
    rec.run(v, 'ingredient', I.dough, I.flour, 2.5, 0);
    const item = (en) => db.prepare("SELECT id FROM items WHERE venue_id = ? AND json_extract(name, '$.en') = ?").get(v, en)?.id;
    const R = (en, lines) => { const id = item(en); if (id) for (const [k, q, loss = 0] of lines) rec.run(v, 'item', id, I[k], q, loss); };
    R('Espresso', [['coffee', 0.016]]);
    R('Macchiato', [['coffee', 0.016], ['milk', 0.05]]);
    R('Cappuccino', [['coffee', 0.016], ['milk', 0.15]]);
    R('Freddo espresso', [['coffee', 0.016]]);
    R('Coca-Cola 0.25 l', [['cola', 1]]);
    R('Fresh orange juice', [['orange', 0.45, 10]]);
    R('Sparkling water', [['water', 1]]);
    R('Skopsko 0.5 l', [['beer', 0.5, 4]]);
    R('Vranec, glass', [['wine', 0.15]]);
    R('Cheese omelette', [['eggs', 3], ['cheese', 0.05], ['bread', 0.25]]);
    R('Toasted sandwich', [['bread', 0.5], ['ham', 0.05], ['kashkaval', 0.05]]);
    R('Shopska salad', [['tomato', 0.15, 8], ['cucumber', 0.1, 5], ['pepper', 0.05, 15], ['cheese', 0.08]]);
    R('Caesar salad', [['chicken', 0.12, 10], ['bread', 0.2], ['kashkaval', 0.02]]);
    R('Baked beans (tavče gravče)', [['beans', 0.15], ['pepper', 0.02]]);
    R('Grilled chicken breast', [['chicken', 0.22, 12], ['potato', 0.25, 15]]);
    R('Grilled trout', [['trout', 0.35, 30]]);
    R('Pizza Capricciosa', [['dough', 1], ['ham', 0.06], ['mushroom', 0.05], ['kashkaval', 0.12]]);
    R('Nutella crêpe', [['flour', 0.06], ['eggs', 1], ['milk', 0.1]]);

    // opening stock: one receipt per supplier five weeks ago
    const move = db.prepare('INSERT INTO stock_moves (venue_id, ingredient_id, location_id, qty, kind, unit_cost, ref_type, ref_id, user_id, ts) VALUES (?,?,?,?,?,?,?,?,?,?)');
    const rc = db.prepare("INSERT INTO receipts (venue_id, supplier_id, doc_type, doc_no, doc_date, location_id, total, vat_total, user_id, ts) VALUES (?,?, 'invoice', ?, ?, ?, ?, ?, 1, ?)");
    const t0 = now - 35 * 86400_000;
    for (const [supId, keys] of [[s1, ['cola', 'water', 'beer', 'wine']], [s2, ['coffee', 'oat']], [s3, ['milk', 'orange', 'eggs', 'cheese', 'kashkaval', 'bread', 'tomato', 'cucumber', 'pepper', 'potato', 'beans', 'flour', 'mushroom']], [s4, ['ham', 'chicken', 'trout']]]) {
      const rid = Number(rc.run(v, supId, `Ф-${1000 + supId}`, new Date(t0).toISOString().slice(0, 10), loc.storage, 0, 0, t0).lastInsertRowid);
      let total = 0;
      for (const k of keys) {
        const i = db.prepare('SELECT * FROM ingredients WHERE id = ?').get(I[k]);
        const qty = Math.max(i.min_stock * 12, 20);
        const bar = ['coffee', 'milk', 'oat', 'cola', 'water', 'beer', 'wine', 'orange'].includes(k);
        move.run(v, i.id, bar ? loc.bar : loc.kitchen, qty, 'receipt', i.cost, 'receipt', rid, 1, t0);
        db.prepare('INSERT INTO cost_history (ingredient_id, supplier_id, cost, ts) VALUES (?,?,?,?)').run(i.id, supId, i.cost, t0);
        total += qty * i.cost;
      }
      db.prepare('UPDATE receipts SET total = ?, vat_total = ? WHERE id = ?').run(Math.round(total), Math.round(total * 0.12), rid);
    }
    move.run(v, I.dough, loc.kitchen, 60, 'produce', null, null, null, 1, t0);

    // staff profiles + shift needs
    db.prepare("UPDATE users SET contract_hours = 40, max_hours = 48, hourly_rate = 160, skills = '[\"waiter\"]' WHERE venue_id = ? AND role = 'waiter'").run(v);
    db.prepare("UPDATE users SET contract_hours = 40, max_hours = 48, hourly_rate = 170, skills = '[\"bar\",\"waiter\"]' WHERE venue_id = ? AND role = 'bar'").run(v);
    db.prepare("UPDATE users SET contract_hours = 40, max_hours = 48, hourly_rate = 190, skills = '[\"kitchen\"]' WHERE venue_id = ? AND role = 'kitchen'").run(v);
    db.prepare("UPDATE users SET contract_hours = 40, max_hours = 48, hourly_rate = 240, skills = '[\"manager\",\"waiter\"]' WHERE venue_id = ? AND role = 'manager'").run(v);
    const u = db.prepare('INSERT INTO users (venue_id, name, phone, role, pin_hash, created_at, contract_hours, max_hours, hourly_rate, skills) VALUES (?,?,?,?,?,?,?,?,?,?)');
    u.run(v, 'Елена', '070000007', 'waiter', hashPin('7777'), now, 32, 40, 160, '["waiter"]');
    u.run(v, 'Бујар', '070000008', 'bar', hashPin('8888'), now, 40, 48, 170, '["bar","waiter"]');
    u.run(v, 'Горан', '070000009', 'kitchen', hashPin('9999'), now, 40, 48, 190, '["kitchen"]');
    u.run(v, 'Магационер', '070000010', 'storekeeper', hashPin('1010'), now, 40, 40, 150, '["storekeeper"]');
    const tpl = Object.fromEntries(db.prepare('SELECT name, id FROM shift_templates WHERE venue_id = ?').all(v).map((t) => [t.name, t.id]));
    const need = db.prepare('INSERT INTO staffing_needs (venue_id, weekday, template_id, role, count) VALUES (?,?,?,?,?)');
    for (let wd = 0; wd < 7; wd++) {
      const busy = wd >= 4;
      need.run(v, wd, tpl['Прва'], 'waiter', 1); need.run(v, wd, tpl['Прва'], 'bar', 1); need.run(v, wd, tpl['Прва'], 'kitchen', 1);
      need.run(v, wd, tpl['Втора'], 'waiter', busy ? 2 : 1); need.run(v, wd, tpl['Втора'], 'bar', 1); need.run(v, wd, tpl['Втора'], 'kitchen', 1);
    }

    // 4 weeks of closed tables with payments, so reports and suggestions have something to show
    const items = db.prepare('SELECT * FROM items WHERE venue_id = ? AND active = 1').all(v);
    const tables = db.prepare("SELECT * FROM tables WHERE venue_id = ? AND kind = 'dine'").all(v);
    const waiters = db.prepare("SELECT id FROM users WHERE venue_id = ? AND role = 'waiter'").all(v).map((x) => x.id);
    const ses = db.prepare("INSERT INTO table_sessions (venue_id, table_id, waiter_id, opened_by, guests, opened_at, closed_at, closed_by, status, payment, total, fiscal_status, channel) VALUES (?,?,?,?,?,?,?,?, 'closed', ?, ?, 'ok', 'dine')");
    const ord = db.prepare("INSERT INTO orders (venue_id, uuid, number, day, session_id, source, waiter_id, created_at) VALUES (?,?,?,?,?,?,?,?)");
    const line = db.prepare("INSERT INTO order_lines (order_id, item_id, name, qty, unit_price, list_price, vat, station_id, status, accepted_at, ready_at, served_at) VALUES (?,?,?,?,?,?,?,?, 'served', ?,?,?)");
    const payIns = db.prepare("INSERT INTO payments (venue_id, session_id, amount, tip, method, status, fiscal_status, fiscal_no, lines, waiter_id, created_by, ts, paid_at) VALUES (?,?,?,?,?, 'paid', 'ok', ?, '[]', ?, ?, ?, ?)");
    let n = 0;
    for (let d = 28; d >= 1; d--) {
      const day = new Date(now - d * 86400_000);
      const wd = (day.getUTCDay() + 6) % 7;
      const visits = Math.round((wd >= 4 ? 55 : 35) * (0.85 + rand() * 0.3));
      const date = day.toISOString().slice(0, 10);
      for (let k = 0; k < visits; k++) {
        const hour = 8 + Math.floor(Math.pow(rand(), 0.8) * 14);
        const opened = Date.parse(`${date}T${String(hour - 1).padStart(2, '0')}:${String(Math.floor(rand() * 60)).padStart(2, '0')}:00Z`);
        const closed = opened + (30 + rand() * 70) * 60_000;
        const w = waiters[Math.floor(rand() * waiters.length)];
        const t = tables[Math.floor(rand() * tables.length)];
        const picks = Array.from({ length: 1 + Math.floor(rand() * 4) }, () => items[Math.floor(Math.pow(rand(), 1.6) * items.length)]);
        const total = picks.reduce((a, i) => a + i.price, 0);
        const sid = Number(ses.run(v, t.id, w, w, 1 + Math.floor(rand() * 4), opened, closed, w, rand() < 0.55 ? 'cash' : 'card', total).lastInsertRowid);
        const oid = Number(ord.run(v, `demo-${sid}-${n++}`, k + 1, date, sid, rand() < 0.25 ? 'guest' : 'waiter', w, opened + 3 * 60_000).lastInsertRowid);
        for (const i of picks) line.run(oid, i.id, JSON.parse(i.name).mk, 1, i.price, i.price, i.vat, i.station_id, opened + 4 * 60_000, opened + 12 * 60_000, opened + 14 * 60_000);
        payIns.run(v, sid, total, rand() < 0.3 ? 20 + Math.floor(rand() * 4) * 10 : 0, rand() < 0.55 ? 'cash' : 'card', `DEMO-H${sid}`, w, w, closed, closed);
        inv.deductOrder(v, oid);
        db.prepare('UPDATE stock_moves SET ts = ? WHERE ref_type = ? AND ref_id IN (SELECT id FROM order_lines WHERE order_id = ?)').run(opened, 'order_line', oid);
      }
    }
    // a weekly delivery a week ago brings stock to a realistic level; milk and cola stay low so the order suggestion has work to do
    const total = (id) => db.prepare('SELECT COALESCE(SUM(qty),0) AS q FROM stock_moves WHERE ingredient_id = ?').get(id).q;
    const where = (k) => (['coffee', 'milk', 'oat', 'cola', 'water', 'beer', 'wine', 'orange'].includes(k) ? loc.bar : loc.kitchen);
    for (const [k, id] of Object.entries(I)) {
      const i = db.prepare('SELECT * FROM ingredients WHERE id = ?').get(id);
      const target = ['milk', 'cola'].includes(k) ? i.min_stock * 0.6 : i.min_stock * 2.5;
      const have = total(id);
      const low = ['milk', 'cola'].includes(k);
      if (have >= target && !low) continue;
      move.run(v, id, where(k), Math.round((target - have) * 1000) / 1000, have > target ? 'count' : i.prepared ? 'produce' : 'receipt', i.cost, null, null, 1, now - 7 * 86400_000);
    }
    // a few write-offs
    const ws = db.prepare("INSERT INTO waste (venue_id, kind, ref_id, qty, location_id, reason, value, user_id, status, approved_by, ts, decided_at) VALUES (?,?,?,?,?,?,?,?, 'approved', 2, ?, ?)");
    ws.run(v, 'ingredient', I.milk, 2, loc.bar, 'expired', 110, 5, now - 5 * 86400_000, now - 5 * 86400_000);
    ws.run(v, 'ingredient', I.beer, 1.5, loc.bar, 'spilled', 143, 5, now - 3 * 86400_000, now - 3 * 86400_000);
    ws.run(v, 'ingredient', I.tomato, 1.2, loc.kitchen, 'expired', 84, 6, now - 2 * 86400_000, now - 2 * 86400_000);
  });
  return true;
}
