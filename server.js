/* TD Dice6: servidor do multiplayer. Não usa nenhum pacote: só o que já vem no Node.
   Cada celular roda a própria mesa. Aqui ficam as salas, a hora de cada onda, as vidas do time, os ataques do duelo e o chat. */
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto"), zlib = require("zlib");
const PORTA = process.env.PORT || 10000, ADMIN = process.env.SENHA_ADMIN || "", agora = () => Date.now();
const T = { preparo: +process.env.T_PREPARO || 30000, intervalo: +process.env.T_INTERVALO || 12000, espera: +process.env.T_ESPERA || 90000, volta: +process.env.T_VOLTA || 90000, ausente: +process.env.T_AUSENTE || 25000 };
const MAX = { gente: 400, ip: 24, sala: 4, tx: 140, quadro: 8192 };

/* ---------- o jogo pelo navegador */
const arq = ["TD_Dice6.html", "index.html", "../dist/TD_Dice6.html"].map((f) => path.join(__dirname, f)).find((f) => fs.existsSync(f)), html = arq ? fs.readFileSync(arq) : Buffer.from("<!doctype html><meta charset=utf-8><p>Falta o arquivo TD_Dice6.html ao lado do server.js."), etag = '"' + crypto.createHash("sha1").update(html).digest("hex").slice(0, 16) + '"';
let gz = null; zlib.gzip(html, { level: 5 }, (e, b) => { if (!e) gz = b; });
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0]; if (q.method !== "GET" && q.method !== "HEAD") { r.writeHead(405); return r.end(); }
  if (u === "/saude") { r.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" }); return r.end(JSON.stringify({ ok: 1, gente: G.size, salas: SALAS.size })); }
  if (u !== "/" && u !== "/index.html" && u !== "/TD_Dice6.html") { r.writeHead(u === "/favicon.ico" ? 204 : 404); return r.end(); }
  const h = { "content-type": "text/html; charset=utf-8", etag, "cache-control": "no-cache", vary: "accept-encoding", "x-content-type-options": "nosniff" }; if ((q.headers["if-none-match"] || "").includes(etag.slice(1, -1))) { r.writeHead(304, h); return r.end(); }
  const c = gz && /\bgzip\b/.test(q.headers["accept-encoding"] || ""), b = c ? gz : html; if (c) h["content-encoding"] = "gzip"; h["content-length"] = b.length; r.writeHead(200, h); r.end(q.method === "HEAD" ? undefined : b);
});

/* ---------- WebSocket na mão: só mensagens de texto curtas */
const quadro = (op, b) => { const n = b.length, h = n < 126 ? Buffer.from([128 | op, n]) : n < 65536 ? Buffer.from([128 | op, 126, n >> 8, n & 255]) : (() => { const x = Buffer.alloc(10); x[0] = 128 | op; x[1] = 127; x.writeBigUInt64BE(BigInt(n), 2); return x; })(); return Buffer.concat([h, b]); };
const IPS = new Map(), CON = new Set();
srv.on("upgrade", (q, s) => {
  s.on("error", () => {}); const k = q.headers["sec-websocket-key"], ip = String(q.headers["x-forwarded-for"] || s.remoteAddress).split(",")[0].trim(); if (!k || !/websocket/i.test(q.headers.upgrade || "") || CON.size >= MAX.gente || (IPS.get(ip) || 0) >= MAX.ip) return s.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
  s.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + crypto.createHash("sha1").update(k + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64") + "\r\n\r\n"); s.setNoDelay(true); s.setTimeout(0); IPS.set(ip, (IPS.get(ip) || 0) + 1);
  const c = { s, vivo: agora(), n: 0, t0: agora(), g: null, morto: 0, manda(o) { if (!c.morto && s.writable) { if (s.writableLength > 1 << 20) return c.fecha(); s.write(quadro(1, Buffer.from(typeof o === "string" ? o : JSON.stringify(o)))); } }, fecha() { if (c.morto) return; c.morto = 1; CON.delete(c); const v = IPS.get(ip) - 1; v > 0 ? IPS.set(ip, v) : IPS.delete(ip); try { s.end(quadro(8, Buffer.alloc(0))); } catch (e) {} setTimeout(() => s.destroy(), 500).unref(); caiu(c); } }; CON.add(c);
  let b = Buffer.alloc(0), partes = [];
  s.on("data", (d) => {
    if (c.morto) return; b = b.length ? Buffer.concat([b, d]) : d; if (b.length > MAX.quadro * 8) return c.fecha();
    while (b.length >= 2) {
      const fim = b[0] & 128, op = b[0] & 15; let n = b[1] & 127, i = 2; if (!(b[1] & 128) || b[0] & 112) return c.fecha(); if (n === 126) { if (b.length < 4) return; n = b.readUInt16BE(2); i = 4; } else if (n === 127) return c.fecha(); if (n > MAX.quadro) return c.fecha(); if (b.length < i + 4 + n) return;
      const m = b.subarray(i, i + 4), p = Buffer.from(b.subarray(i + 4, i + 4 + n)); for (let j = 0; j < n; j++) p[j] ^= m[j & 3]; b = b.subarray(i + 4 + n); c.vivo = agora();
      if (op === 8) return c.fecha(); if (op === 9) { s.write(quadro(10, p)); continue; } if (op === 10) continue; if (op === 2 || op > 2) return c.fecha();
      partes.push(p); if (partes.length > 4) return c.fecha(); if (!fim) continue; const tx = Buffer.concat(partes).toString("utf8"); partes = [];
      if (c.vivo - c.t0 > 2000) { c.t0 = c.vivo; c.n = 0; } if (++c.n > 60) return c.fecha(); let o; try { o = JSON.parse(tx); } catch (e) { continue; } if (o && typeof o === "object" && typeof o.t === "string") try { recebe(c, o); } catch (e) { console.error("erro em", o.t, e.message); } if (c.morto) return;
    }
  });
  s.on("close", () => c.fecha()); s.on("end", () => c.fecha());
});

/* ---------- gente, salas e chat */
const G = new Map(), SALAS = new Map(), BAN = new Set(), GERAL = []; let uid = 0;
const num = (v, a, z) => (Number.isFinite(v) ? Math.min(z, Math.max(a, v)) : a), txt = (v, n) => String(v === undefined || v === null ? "" : v).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
const FEIO = /(c+a+r+a+l+h+o+|\bp+o+r+r+a+\b|\bp+u+t+[ao]+s?\b|\bf+d+p+\b|\bv+i+a+d+[oi]\w*|\bb+u+c+e+t+\w*|\bc+u+z+[aã]+o+|\bf+o+d+[ae]\w*|\bf+u+d+e+\w*|\bm+e+r+d+a+\w*|\ba+r+r+o+m+b+a+d+\w*|\bn+a+z+i+\w*|\be+s+t+u+p+r+\w*|\bp+i+r+o+c+a+\w*|\bf+u+c+k+\w*|\bb+i+t+c+h+\w*|\bn+i+g+g+\w*)/gi;
const limpa = (s) => s.replace(FEIO, (m) => "*".repeat(m.length)).replace(/(https?:\/\/|www\.)\S+|\b[\w-]+\.(com|net|org|gg|io|me|br|xyz|app|tv)\b\S*/gi, "(link)").replace(/(?:\d[\s().-]?){8,}/g, "(número)");
const eu = (g) => ({ id: g.id, n: g.n, nv: g.nv, im: g.im }), erro = (g, m) => g.c && g.c.manda({ t: "erro", m });
const todos = (s, o, menos) => { const x = JSON.stringify(o); for (const g of s.L) if (g.c && g !== menos) g.c.manda(x); };
const naRede = () => { let n = 0; for (const g of G.values()) if (g.c) n++; return n; };
const verS = (s) => ({ t: "sala", on: naRede(), c: s.c, tipo: s.tipo, modo: s.modo, ar: s.ar, pub: s.pub, dono: s.dono, jogando: s.jogo ? 1 : 0, L: s.L.map((g) => Object.assign(eu(g), { pr: g.pr ? 1 : 0, dk: g.dk, on: g.c ? 1 : 0, jog: g.e && s.jogo ? 1 : 0 })) }), avisa = (s) => todos(s, verS(s));
const lista = () => ({ t: "lista", on: naRede(), L: [...SALAS.values()].filter((s) => s.pub && !s.jogo && s.L.length < MAX.sala).slice(-30).reverse().map((s) => ({ c: s.c, tipo: s.tipo, modo: s.modo, ar: s.ar, n: s.L.length, d: (s.L.find((g) => g.id === s.dono) || s.L[0]).n })) });
const fala = (s, tx) => { const m = { t: "chat", o: "s", id: 0, n: "", tx, q: agora() }; s.chat.push(m); if (s.chat.length > 40) s.chat.shift(); todos(s, m); };
const LET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", codigo = () => { let c; do c = [...crypto.randomBytes(4)].map((v) => LET[v % LET.length]).join(""); while (SALAS.has(c)); return c; };
const TIPOS = ["junto", "duelo"], MODOS = ["historia", "infinito", "caos", "chefoes", "diario"], ajusta = (s, o) => { if (TIPOS.includes(o.tipo)) s.tipo = o.tipo; if (MODOS.includes(o.modo)) s.modo = o.modo; if (typeof o.ar === "string" && /^[a-z_]{1,30}$/.test(o.ar)) s.ar = o.ar; if (o.pub !== undefined) s.pub = o.pub ? 1 : 0; };
const cria = (g, o) => { sai(g); const s = { c: codigo(), tipo: "junto", modo: "infinito", ar: "castelo", pub: 1, dono: g.id, L: [], chat: [], jogo: null, v: g.v, em: agora() }; ajusta(s, o); SALAS.set(s.c, s); poe(g, s); return s; };
const poe = (g, s) => { g.s = s; g.pr = 0; g.e = null; s.L.push(g); s.em = agora(); g.c && g.c.manda({ t: "hist", o: "s", L: s.chat }); fala(s, `${g.n} entrou na sala`); avisa(s); };
const entra = (g, s) => { if (!s) return erro(g, "Não achei essa sala. Confira o código."); if (g.s === s) return avisa(s); if (s.v !== g.v) return erro(g, "Essa sala usa outra versão do jogo. Atualize a página."); if (s.jogo) return erro(g, "Essa sala já está jogando. Tente daqui a pouco."); if (s.L.length >= MAX.sala) return erro(g, "Essa sala está cheia."); if (s.fora && s.fora.has(g.k)) return erro(g, "O dono tirou você dessa sala."); sai(g); poe(g, s); };
const sai = (g, calado) => { const s = g.s; if (!s) return; g.s = null; const e = g.e; g.pr = 0; s.L = s.L.filter((x) => x !== g); if (!s.L.length) { SALAS.delete(s.c); if (s.jogo) s.jogo.fim = 1; g.e = null; return; } if (!calado) fala(s, `${g.n} saiu`); if (s.dono === g.id) s.dono = (s.L.find((x) => x.c) || s.L[0]).id; if (s.jogo && e && !e.fim) { e.fim = "saiu"; e.lugar = lugar(s); placar(s); confere(s); } g.e = null; avisa(s); };
const caiu = (c) => { const g = c.g; if (!g || g.c !== c) return; g.c = null; g.caiu = agora(); if (g.s) avisa(g.s); };

/* ---------- partida: w é a onda liberada. Ninguém começa uma onda antes de o servidor liberar */
const vivos = (s) => s.jogo.P.filter((e) => !e.fim), ativo = (e) => !e.fim && e.g.c && agora() - e.vi_ < T.ausente;
const comeca = (s) => { const n = s.L.length; s.jogo = { w: 0, P: [], vida: 20 * n, sem: crypto.randomInt(1e9), prazo: agora() + T.preparo, q: 0, fim: 0, ini: agora(), pront: 0 }; s.L.forEach((g, i) => { g.pr = 0; g.e = { g, id: g.id, n: g.n, im: g.im, i, vi: 20, w: 0, f: 0, ab: 0, pw: 0, px: 0, fim: null, lugar: 0, vi_: agora() + 15000, atq: {} }; s.jogo.P.push(g.e); }); s.jogo.pub = { t: "jogo", c: s.c, tipo: s.tipo, modo: s.modo, ar: s.ar, sem: s.jogo.sem, dia: s.dia || 0, s: T.preparo / 1000, L: s.L.map(eu) }; todos(s, s.jogo.pub); avisa(s); placar(s); };
const placar = (s) => { const j = s.jogo; if (j) todos(s, { t: "pl", w: j.w, v: s.tipo === "junto" ? j.vida : undefined, L: j.P.map((e) => [e.id, e.vi, e.w, e.f, e.ab, e.pw, e.fim ? e.fim : ativo(e) ? "" : "fora", e.px > j.w ? 1 : 0]) }); };
const abre = (s) => { const j = s.jogo; j.w++; j.prazo = 0; j.t0 = 0; todos(s, { t: "abre", w: j.w }); };
const lugar = (s) => s.jogo.P.filter((e) => !e.fim).length + 1;
const passo = (s) => {
  const j = s.jogo; if (!j || j.fim) return; const t = agora(); for (const e of vivos(s)) if (t - e.vi_ > T.volta) { e.fim = "saiu"; e.lugar = lugar(s) + 1; fala(s, `${e.n} ficou fora tempo demais`); const g = e.g; if (g.c) g.c.manda({ t: "solta" }); confere(s); if (j.fim) return; } const A = j.P.filter(ativo); if (!A.length) { if (!vivos(s).length || t - Math.max(...j.P.map((e) => e.vi_)) > T.volta + 5000) acaba(s, "vazio"); return; }
  if (!j.w) { if (t > j.prazo || A.every((e) => e.px >= 1)) abre(s); return; }
  const pront = A.filter((e) => e.f >= j.w); if (pront.length && !j.t0) j.t0 = t;
  if (pront.length === A.length || (j.t0 && t - j.t0 > T.espera && A.every((e) => e.f >= j.w - 2))) { if (!j.prazo) { j.prazo = t + T.intervalo; todos(s, { t: "conta", w: j.w + 1, s: T.intervalo / 1000 }); } if (t > j.prazo || A.every((e) => e.px > j.w)) abre(s); }
};
/* duelo: sobra um; juntos: todos caem quando a vida do time acaba e vencem quando todos terminam */
const confere = (s) => { const j = s.jogo; if (!j || j.fim) return; const V = vivos(s), ok = j.P.filter((e) => e.fim === "ganhou"); if (s.tipo === "duelo") { if (V.length === 1 && !ok.length && j.P.length > 1) { V[0].fim = "venceu"; V[0].lugar = 1; return acaba(s, "sobrou"); } if (!V.length) return acaba(s, "todos"); } else { if (j.vida <= 0) { for (const e of V) e.fim = "perdeu"; return acaba(s, "perdeu"); } if (!V.length) return acaba(s, ok.length ? "ganhou" : "saiu"); } };
const acaba = (s, m) => { const j = s.jogo; if (!j || j.fim) return; j.fim = 1; const P = j.P.slice(), O = { ganhou: 0, venceu: 0, perdeu: 1, saiu: 2 }; P.sort((a, b) => (O[a.fim] || 0) - (O[b.fim] || 0) || (a.fim === "ganhou" ? b.vi - a.vi || b.ab - a.ab : (a.lugar || 9) - (b.lugar || 9))); P.forEach((e, i) => (e.lugar = i + 1)); placar(s); todos(s, { t: "res", tipo: s.tipo, m, w: j.w, L: P.map((e) => ({ id: e.id, n: e.n, im: e.im, l: e.lugar, vi: e.vi, w: e.w, ab: e.ab, pw: e.pw, f: e.fim })) }); s.jogo = null; s.em = agora(); for (const g of s.L) { g.e = null; g.pr = 0; } for (const g of s.L.slice()) if (!g.c && agora() - g.caiu > T.volta) sai(g); if (SALAS.has(s.c)) avisa(s); };

/* ---------- mensagens */
const M = {
  cria: (g, o) => cria(g, o), entra: (g, o) => entra(g, SALAS.get(txt(o.c, 6).toUpperCase())), sai: (g) => { sai(g); g.c.manda({ t: "fora" }); }, lista: (g) => g.c.manda(lista()),
  rapida: (g, o) => { const tipo = TIPOS.includes(o.tipo) ? o.tipo : "junto", s = [...SALAS.values()].find((s) => s.pub && !s.jogo && s.tipo === tipo && s.v === g.v && s.L.length < MAX.sala && s !== g.s && !(s.fora && s.fora.has(g.k)) && s.L.some((x) => x.c)); s ? entra(g, s) : cria(g, { tipo, modo: "infinito", ar: "castelo", pub: 1 }); },
  cfg: (g, o) => { const s = g.s; if (!s || s.dono !== g.id || s.jogo) return; ajusta(s, o); for (const x of s.L) x.pr = 0; avisa(s); },
  pronto: (g, o) => { if (!g.s || g.s.jogo) return; g.pr = o.v ? 1 : 0; if (Array.isArray(o.dk)) g.dk = o.dk.slice(0, 8).map((k) => txt(k, 20)).filter((k) => /^\w+$/.test(k)); avisa(g.s); },
  comeca: (g, o) => { const s = g.s; if (!s || s.jogo || s.dono !== g.id) return; const on = s.L.filter((x) => x.c); for (const x of s.L.slice()) if (!x.c) sai(x); if (on.length < 2) return erro(g, "Falta mais um jogador. Passe o código da sala."); if (on.some((x) => x !== g && !x.pr)) return erro(g, "Ainda tem gente que não tocou em Pronto."); s.dia = num(o.dia, 0, 99999999) | 0; comeca(s); },
  expulsa: (g, o) => { const s = g.s, x = s && s.L.find((x) => x.id === o.id); if (!x || s.jogo || s.dono !== g.id || x === g) return; (s.fora = s.fora || new Set()).add(x.k); sai(x); if (x.c) { x.c.manda({ t: "fora" }); erro(x, "O dono tirou você da sala."); } },
  /* estado da mesa, mandado cerca de uma vez por segundo enquanto a tela está aberta */
  est: (g, o) => { const e = g.e, s = g.s; if (!e || !s || !s.jogo || e.fim) return; e.vi_ = agora(); e.w = num(o.w, 0, s.jogo.w); e.f = Math.max(e.f, num(o.f, 0, s.jogo.w)); e.vi = num(o.vi, 0, 999); e.ab = num(o.ab, 0, 1e9); e.pw = num(o.pw, 0, 1e18); if (s.tipo === "junto" && o.dv) { const d = num(o.dv, -60, 30) | 0; s.jogo.vida = Math.max(0, s.jogo.vida + d); placar(s); confere(s); } if (s.jogo) passo(s); },
  px: (g, o) => { const e = g.e, s = g.s; if (!e || !s.jogo) return; e.vi_ = Math.max(e.vi_, agora()); e.px = num(o.w, 0, s.jogo.w + 1); placar(s); passo(s); },
  fim: (g, o) => { const e = g.e, s = g.s; if (!e || !s.jogo || e.fim) return; if (s.tipo === "junto" && o.r !== "ganhou") return; e.fim = o.r === "ganhou" ? "ganhou" : "perdeu"; e.lugar = e.fim === "ganhou" ? 1 : lugar(s) ; e.vi = num(o.vi, 0, 999); e.ab = num(o.ab, 0, 1e9); if (o.w) e.w = num(o.w, 0, s.jogo.w); if (e.fim === "perdeu") fala(s, `${g.n} caiu na onda ${e.w}`); placar(s); confere(s); },
  /* juntos: mandar moedas. duelo: mandar inimigos */
  moedas: (g, o) => { const s = g.s, e = g.e, x = s && s.jogo && s.jogo.P.find((p) => p.id === o.p); if (!e || e.fim || !x || x === e || x.fim || !x.g.c || s.tipo !== "junto") return; const v = Math.floor(num(o.v, 0, 1e15)); if (v < 1) return; x.g.c.manda({ t: "moedas", de: g.n, v }); fala(s, `${g.n} mandou moedas para ${x.n}`); },
  ataca: (g, o) => { const s = g.s, e = g.e, j = s && s.jogo, x = j && j.P.find((p) => p.id === o.p), k = txt(o.k, 12); if (!e || e.fim || s.tipo !== "duelo" || !/^[a-z]+$/.test(k)) return; const w = j.w, nao = (m) => g.c.manda({ t: "ataquenao", k, r: o.r, m }); if (!x || x === e || x.fim || !x.g.c) return nao("Esse jogador já saiu."); if (w < 3) return nao("Os ataques abrem na onda 3."); if ((e.atq[w] || 0) >= 3) return nao("Só 3 ataques por onda."); e.atq[w] = (e.atq[w] || 0) + 1; x.g.c.manda({ t: "ataque", de: g.n, k }); g.c.manda({ t: "ataqueok", k, n: x.n, resta: 3 - e.atq[w] }); fala(s, `${g.n} atacou ${x.n}`); },
  chat: (g, o) => {
    let tx = txt(o.tx, MAX.tx); if (!tx) return; const t = agora();
    if (tx[0] === "/") { const [c, ...r] = tx.slice(1).split(" "), v = r.join(" "); if (c === "admin" && ADMIN && (g.ten = (g.ten || 0) + 1) < 6 && v === ADMIN) { g.adm = 1; return erro(g, "Você está como administrador."); } if (!g.adm) return erro(g, "Comando não existe."); if (c === "limpar") { GERAL.length = 0; for (const x of G.values()) x.c && x.c.manda({ t: "hist", o: "g", L: [] }); return; } const x = [...G.values()].find((x) => String(x.id) === v.replace("#", "")); if (c === "banir" && x) { BAN.add(x.k); erro(x, "Você foi banido do servidor."); sai(x); x.c && x.c.fecha(); return erro(g, x.n + " foi banido até o servidor reiniciar."); } return erro(g, "Use /limpar ou /banir número."); }
    g.ch = g.ch.filter((q) => t - q < 10000); if (g.ch.length >= 6) return erro(g, "Calma! Espere uns segundos para escrever de novo."); g.ch.push(t); if (tx.length > 8 && tx === tx.toUpperCase() && /[A-Z]{6}/.test(tx)) tx = tx[0] + tx.slice(1).toLowerCase(); const m = { t: "chat", o: o.o === "s" ? "s" : "g", id: g.id, n: g.n, tx: limpa(tx), q: t }; if (m.o === "s") { const s = g.s; if (!s) return; s.chat.push(m); if (s.chat.length > 40) s.chat.shift(); todos(s, m); } else { GERAL.push(m); if (GERAL.length > 60) GERAL.shift(); const x = JSON.stringify(m); for (const y of G.values()) y.c && y.c.manda(x); }
  }
};
const recebe = (c, o) => {
  if (o.t === "oi") { const k = txt(o.k, 64); if (k.length < 16) return c.fecha(); if (BAN.has(k)) { c.manda({ t: "erro", m: "Você foi banido deste servidor." }); return c.fecha(); } if (c.g && c.g.k !== k) return; let g = G.get(k); if (!g) { g = { k, id: ++uid, s: null, ch: [], dk: [], pr: 0 }; G.set(k, g); } if (g.c && g.c !== c) { const v = g.c; g.c = null; v.manda({ t: "outra" }); v.fecha(); } c.g = g; g.c = c; g.v = txt(o.v, 12); g.n = limpa(txt(o.n, 14)) || "Jogador"; g.nv = num(o.nv, 1, 999) | 0; g.im = /^\w{1,20}$/.test(o.im) ? o.im : "";
    c.manda({ t: "oi", id: g.id, on: naRede(), L: GERAL }); if (g.s) { c.manda({ t: "hist", o: "s", L: g.s.chat }); if (g.e && g.s.jogo) { g.e.vi_ = agora() + 3000; if (o.jogo === g.s.jogo.sem) { c.manda({ t: "segue", w: g.s.jogo.w, v: g.s.tipo === "junto" ? g.s.jogo.vida : undefined }); placar(g.s); avisa(g.s); } else { sai(g); c.manda({ t: "fora" }); } } else avisa(g.s); } else c.manda({ t: "fora" }); return; }
  if (!c.g) return; if (o.t === "p") return c.manda({ t: "p", on: naRede() }); if (Object.prototype.hasOwnProperty.call(M, o.t)) M[o.t](c.g, o);
};
setInterval(() => { for (const s of [...SALAS.values()]) if (s.jogo) { passo(s); if (s.jogo) placar(s); } }, 1000).unref();
setInterval(() => { const t = agora(); for (const c of [...CON]) { if (t - c.vivo > 75000 || (!c.g && t - c.t0 > 15000)) c.fecha(); else if (c.s.writable) c.s.write(quadro(9, Buffer.alloc(0))); } for (const g of [...G.values()]) if (!g.c && t - g.caiu > T.volta) { sai(g); G.delete(g.k); } for (const s of [...SALAS.values()]) if (!s.jogo && t - s.em > 45 * 60000) for (const g of s.L.slice()) { g.c && g.c.manda({ t: "fora" }); sai(g, 1); } }, Math.min(10000, T.volta)).unref();
srv.listen(PORTA, "0.0.0.0", () => console.log("TD Dice6 no ar na porta " + PORTA + (arq ? "" : " (falta o TD_Dice6.html)")));
process.on("SIGTERM", () => { for (const c of [...CON]) { c.manda({ t: "cai" }); c.fecha(); } setTimeout(() => process.exit(0), 400); });
