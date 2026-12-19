const express = require('express');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const SECRET = process.env.JWT_SECRET || 'change-me';
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && !/localhost/.test(process.env.DATABASE_URL) ? { rejectUnauthorized: false } : false
});

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, hash TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE IF NOT EXISTS ads (
      id SERIAL PRIMARY KEY, user_id INT REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL, category TEXT NOT NULL, price INT NOT NULL DEFAULT 0,
      city TEXT NOT NULL, description TEXT DEFAULT '', phone TEXT DEFAULT '', created_at TIMESTAMPTZ DEFAULT now());
    ALTER TABLE ads ADD COLUMN IF NOT EXISTS photo TEXT;
    CREATE TABLE IF NOT EXISTS otp (phone TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires TIMESTAMPTZ NOT NULL, tries INT DEFAULT 0);`);
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM ads');
  if (rows[0].n === 0) {
    const demo = [
      ['Toyota Corolla 2012', 'Véhicules', 4500000, 'Abidjan'],
      ['Studio à louer', 'Immobilier', 90000, 'Abidjan'],
      ['Smartphone 128 Go', 'Téléphones', 120000, 'Bouaké'],
      ['Canapé 5 places', 'Maison', 85000, 'Yamoussoukro'],
      ['Plombier disponible', 'Services', 5000, 'San-Pédro']
    ];
    for (const d of demo)
      await pool.query('INSERT INTO ads(title,category,price,city) VALUES($1,$2,$3,$4)', d);
  }
}

function auth(req, res, next) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  try { req.user = jwt.verify(t, SECRET); next(); }
  catch { res.status(401).json({ error: 'Connectez-vous pour continuer.' }); }
}
const token = u => jwt.sign({ id: u.id, email: u.email }, SECRET, { expiresIn: '30d' });
const wrap = fn => (req, res) => fn(req, res).catch(e => { console.error(e); res.status(500).json({ error: 'Erreur serveur.' }); });

app.post('/api/register', wrap(async (req, res) => {
  const { email, password } = req.body || {};
  if (!/^\S+@\S+\.\S+$/.test(email || '') || (password || '').length < 6)
    return res.status(400).json({ error: 'E-mail valide et mot de passe de 6 caractères minimum requis.' });
  const hash = await bcrypt.hash(password, 10);
  try {
    const { rows } = await pool.query('INSERT INTO users(email,hash) VALUES($1,$2) RETURNING id,email', [email.toLowerCase(), hash]);
    res.json({ token: token(rows[0]), email: rows[0].email });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Cet e-mail a déjà un compte. Connectez-vous.' });
    throw e;
  }
}));

app.post('/api/login', wrap(async (req, res) => {
  const { email, password } = req.body || {};
  const { rows } = await pool.query('SELECT * FROM users WHERE email=$1', [(email || '').toLowerCase()]);
  if (!rows[0] || !(await bcrypt.compare(password || '', rows[0].hash)))
    return res.status(401).json({ error: 'E-mail ou mot de passe incorrect.' });
  res.json({ token: token(rows[0]), email: rows[0].email });
}));

app.get('/api/ads', wrap(async (req, res) => {
  const { q, category, city, max, sort, mine } = req.query;
  const w = [], p = [];
  if (q) { p.push('%' + q + '%'); w.push(`(title ILIKE $${p.length} OR description ILIKE $${p.length})`); }
  if (category) { p.push(category); w.push(`category=$${p.length}`); }
  if (city) { p.push(city); w.push(`city=$${p.length}`); }
  if (max) { p.push(parseInt(max)); w.push(`price<=$${p.length}`); }
  if (mine) {
    try {
      const u = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET);
      p.push(u.id); w.push(`user_id=$${p.length}`);
    } catch { return res.status(401).json({ error: 'Connectez-vous pour voir vos annonces.' }); }
  }
  const order = sort === 'price_asc' ? 'price ASC' : sort === 'price_desc' ? 'price DESC' : 'created_at DESC';
  const { rows } = await pool.query(`SELECT id,user_id,title,category,price,city,description,phone,created_at,(photo IS NOT NULL) AS has_photo FROM ads ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY ${order} LIMIT 100`, p);
  res.json(rows);
}));

app.post('/api/ads', auth, wrap(async (req, res) => {
  const { title, category, price, city, description, phone, photo } = req.body || {};
  if (!title || !category || !city) return res.status(400).json({ error: 'Titre, catégorie et ville sont obligatoires.' });
  const { rows } = await pool.query(
    'INSERT INTO ads(user_id,title,category,price,city,description,phone,photo) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
    [req.user.id, title.slice(0, 120), category, parseInt(price) || 0, city, (description || '').slice(0, 2000), (phone || '').slice(0, 20),
     /^data:image\/jpeg;base64,/.test(photo || '') && photo.length < 1500000 ? photo : null]);
  res.json(rows[0]);
}));

app.delete('/api/ads/:id', auth, wrap(async (req, res) => {
  const r = await pool.query('DELETE FROM ads WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
  res.json({ deleted: r.rowCount });
}));

app.get('/api/ads/:id/photo', wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT photo FROM ads WHERE id=$1', [req.params.id]);
  if (!rows[0] || !rows[0].photo) return res.status(404).end();
  res.set('Content-Type', 'image/jpeg').set('Cache-Control', 'public, max-age=86400');
  res.send(Buffer.from(rows[0].photo.split(',')[1], 'base64'));
}));

async function sendTwilio(to, channel, body) {
  const { TWILIO_SID: sid, TWILIO_TOKEN: tok, TWILIO_FROM: from, TWILIO_WHATSAPP_FROM: wa } = process.env;
  const wh = channel === 'whatsapp';
  if (!sid || !tok || !(wh ? wa : from)) throw new Error('NOT_CONFIGURED');
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(sid + ':' + tok).toString('base64') },
    body: new URLSearchParams({ To: (wh ? 'whatsapp:' : '') + '+' + to, From: (wh ? 'whatsapp:' : '') + (wh ? wa : from), Body: body })
  });
  if (!r.ok) throw new Error('SEND_FAILED');
}
const normPhone = p => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 ? '225' + d : d.length === 13 && d.startsWith('225') ? d : null; };

app.post('/api/otp/send', wrap(async (req, res) => {
  const phone = normPhone(req.body.phone);
  if (!phone) return res.status(400).json({ error: 'Entrez un numéro ivoirien à 10 chiffres.' });
  const old = await pool.query('SELECT expires FROM otp WHERE phone=$1', [phone]);
  if (old.rows[0] && new Date(old.rows[0].expires) - Date.now() > 4 * 60000)
    return res.status(429).json({ error: 'Un code vient d’être envoyé. Attendez 1 minute avant d’en demander un autre.' });
  const code = String(Math.floor(100000 + Math.random() * 900000));
  try { await sendTwilio(phone, req.body.channel === 'whatsapp' ? 'whatsapp' : 'sms', `KOFAMIL : votre code est ${code}`); }
  catch (e) {
    return res.status(503).json({ error: e.message === 'NOT_CONFIGURED' ? 'L’envoi de codes n’est pas encore activé sur ce site. Utilisez votre e-mail.' : 'Le code n’a pas pu être envoyé. Vérifiez le numéro et réessayez.' });
  }
  await pool.query(`INSERT INTO otp(phone,code_hash,expires,tries) VALUES($1,$2,now()+interval '5 minutes',0)
    ON CONFLICT (phone) DO UPDATE SET code_hash=$2, expires=now()+interval '5 minutes', tries=0`, [phone, await bcrypt.hash(code, 8)]);
  res.json({ sent: true });
}));

app.post('/api/otp/verify', wrap(async (req, res) => {
  const phone = normPhone(req.body.phone);
  const { rows } = await pool.query('SELECT * FROM otp WHERE phone=$1', [phone]);
  const o = rows[0];
  if (!o || new Date(o.expires) < new Date() || o.tries >= 5)
    return res.status(400).json({ error: 'Code expiré. Demandez un nouveau code.' });
  if (!(await bcrypt.compare(String(req.body.code || ''), o.code_hash))) {
    await pool.query('UPDATE otp SET tries=tries+1 WHERE phone=$1', [phone]);
    return res.status(400).json({ error: 'Code incorrect.' });
  }
  await pool.query('DELETE FROM otp WHERE phone=$1', [phone]);
  const mail = phone + '@phone.kofamil';
  let u = (await pool.query('SELECT id,email FROM users WHERE email=$1', [mail])).rows[0];
  if (!u) u = (await pool.query('INSERT INTO users(email,hash) VALUES($1,$2) RETURNING id,email', [mail, await bcrypt.hash(String(Math.random()), 8)])).rows[0];
  res.json({ token: token(u), email: '+' + phone });
}));

app.get('/api/health', (_, res) => res.json({ ok: true }));

const port = process.env.PORT || 3000;
init().then(() => app.listen(port, () => console.log('KOFAMIL sur le port ' + port)))
  .catch(e => { console.error('Base de données injoignable :', e.message); process.exit(1); });
