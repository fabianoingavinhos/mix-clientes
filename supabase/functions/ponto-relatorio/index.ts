// Edge Function "ponto-relatorio": monta o relatório diário do controle de ponto em PDF
// (dia anterior, por padrão) e envia por e-mail aos destinatários cadastrados.
//
// Segredos (Supabase > Edge Functions > Secrets):
//   SMTP_SENHA     senha da caixa que envia (obrigatório para enviar)
//   SMTP_HOST      opcional; padrão email-ssl.com.br (Locaweb)
//   SMTP_PORTA     opcional; padrão 465 (SSL). As portas 25 e 587 não saem das Edge Functions.
//   SMTP_USUARIO   opcional; padrão = remetente cadastrado em ponto_config
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já existem no ambiente da função.
//
// Quem pode chamar: o administrador ou quem tem a rotina "ponto" (botões da tela), ou o agendador
// (pg_cron), com o cabeçalho x-cron-secret igual a ponto_config.cron_token.
//
// Corpo: {"modo": "enviar" | "previa", "data": "AAAA-MM-DD"}
//   enviar  gera o PDF e manda para os e-mails de ponto_config.relatorio_emails
//   previa  só devolve o PDF (base64), sem enviar nada
import { createClient } from "npm:@supabase/supabase-js@2";
import { jsPDF } from "npm:jspdf@2.5.1";
import autoTableMod from "npm:jspdf-autotable@3.8.2";
import nodemailer from "npm:nodemailer@6.9.14";
// O pacote pode chegar como função ou como { default }, conforme o ambiente.
const autoTable = typeof autoTableMod === "function" ? autoTableMod : (autoTableMod.default || autoTableMod.autoTable);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const EMPRESA = "Ingá Vinhos";
const MIN_INTERVALO = 60;      // intervalo mínimo em jornada acima de 6h (CLT, art. 71)
const LIMITE_SEMANA = 44 * 60; // jornada semanal máxima
const LIMITE_HE_MES = 20 * 60; // mesmo limite padrão da tela para "excesso de hora extra"
const DIAS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

const p2 = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
const deIso = (s) => new Date(s + "T12:00:00Z");
const soma = (s, n) => { const d = deIso(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const dataBR = (s) => s.slice(8, 10) + "/" + s.slice(5, 7) + "/" + s.slice(0, 4);
const hojeRecife = () => iso(new Date(Date.now() - 3 * 3600 * 1000)); // UTC-3, sem horário de verão
const emMin = (h) => +h.slice(0, 2) * 60 + +h.slice(3, 5);
const hm = (m) => p2(Math.floor(m / 60)) + ":" + p2(Math.round(m) % 60);
const fmtH = (min) => min == null ? "-" : (min < 0 ? "-" : "") + p2(Math.floor(Math.abs(min) / 60)) + ":" + p2(Math.abs(min) % 60);
const dur = (m) => { m = Math.round(Math.abs(m)); return m >= 60 ? Math.floor(m / 60) + "h" + p2(m % 60) : m + " min"; };
const minutos = (v) => { const m = /^\s*(-)?(\d+):(\d{2})\s*$/.exec(v == null ? "" : String(v)); return m ? (m[1] ? -1 : 1) * (+m[2] * 60 + +m[3]) : null; };
const mediana = (a) => { const s = [...a].sort((x, y) => x - y), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const int = (n) => new Intl.NumberFormat("pt-BR").format(n);
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const metros = (la1, lo1, la2, lo2) => { const r = Math.PI / 180, a = Math.sin((la2 - la1) * r / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin((lo2 - lo1) * r / 2) ** 2; return Math.round(2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)))); };

// Lê uma tabela inteira, de 1.000 em 1.000 linhas.
async function tudo(montar) {
  const out = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await montar().range(i, i + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
}

// ---------------------------------------------------------------- dados do relatório
async function lerDados(admin, dia) {
  const mesIni = dia.slice(0, 8) + "01";
  const [a, m] = dia.split("-").map(Number);
  const mesFim = dia.slice(0, 8) + p2(new Date(Date.UTC(a, m, 0)).getUTCDate());
  const ds = deIso(dia).getUTCDay(), semIni = soma(dia, -((ds + 6) % 7)); // segunda-feira da semana
  const desde = [semIni, soma(mesIni, -1)].sort()[0];
  const [func, bat, res, esc_, jor, afa, end, ale, cfg, ind] = await Promise.all([
    tudo(() => admin.from("ponto_funcionarios").select("pis,matricula,nome,departamento,cargo,ativo").order("nome").order("pis")),
    tudo(() => admin.from("ponto_batidas").select("pis,data,hora,lat,lng,nrep").gte("data", desde).lte("data", mesFim).order("data").order("hora").order("pis")),
    tudo(() => admin.from("ponto_resultados").select("matricula,nome,valor").eq("competencia", mesIni).order("matricula").order("nome")),
    tudo(() => admin.from("ponto_escala").select("matricula,data,escala,jornada").gte("data", mesIni).lte("data", mesFim).order("matricula").order("data")),
    tudo(() => admin.from("ponto_jornadas").select("escala,jornada,entrada,intervalo_ini,intervalo_fim,saida").order("escala").order("jornada")),
    tudo(() => admin.from("ponto_afastamentos").select("cod,matricula,motivo,inicio,fim").lte("inicio", dia).gte("fim", dia).order("cod")),
    tudo(() => admin.from("ponto_enderecos").select("matricula,lat,lng").order("matricula")),
    tudo(() => admin.from("ponto_alertas").select("pis,entrada_prevista").eq("data", dia).order("pis")),
    admin.from("ponto_config").select("raio_casa_m").eq("id", 1).maybeSingle(),
    admin.rpc("ponto_indicadores", { p_fim: mesIni, p_meses: 6, p_min_intervalo: MIN_INTERVALO }),
  ]);
  return { dia, mesIni, mesFim, semIni, func, bat, res, escala: esc_, jornadas: jor, afast: afa, enderecos: end, alertas: ale,
    raio: (cfg.data && cfg.data.raio_casa_m) || 150, hist: !ind.error && Array.isArray(ind.data) ? ind.data : [] };
}

// Horas trabalhadas de um dia, pelas batidas aos pares (mesma regra da tela).
function trabDia(hs) {
  if (!hs || !hs.length) return null;
  const m = hs.map(emMin).sort((x, y) => x - y);
  if (m[0] < 240) return { min: null, noturno: true };
  let min = 0; for (let i = 0; i + 1 < m.length; i += 2) min += m[i + 1] - m[i];
  return { min, parcial: m.length % 2 === 1 };
}
const txtTrab = (t) => !t ? "-" : t.noturno ? "noturno" : fmtH(t.min) + (t.parcial ? " (parcial)" : "");

// Alertas legais do mês (tolerância, interjornada, intrajornada, mais de 2h extras): mesma regra da tela.
function legais(D, pessoaDia, porPis, hoje) {
  const dias = new Map();
  for (const [k, hs] of pessoaDia) { const pis = k.slice(0, -11), d = k.slice(-10); if (!porPis.has(pis) || !porPis.get(pis).ativo) continue; if (!dias.has(pis)) dias.set(pis, new Map()); dias.get(pis).set(d, hs.map(emMin)); }
  const noturno = (m) => m.some((x) => x < 240);
  const escala = new Map(); for (const e of D.escala) if (e.escala) escala.set(e.matricula + "|" + e.data, e.escala + "||" + (e.jornada || ""));
  const jornadas = new Map(); for (const j of D.jornadas) jornadas.set(j.escala + "||" + (j.jornada || ""), j);
  const amostras = new Map();
  const guarda = (k, m) => { if (!amostras.has(k)) amostras.set(k, { 2: [], 4: [] }); amostras.get(k)[m.length].push(m); };
  for (const [pis, ds] of dias) for (const [d, m] of ds) {
    if (d < D.mesIni || d === hoje || noturno(m) || (m.length !== 2 && m.length !== 4)) continue;
    const J = escala.get(porPis.get(pis).matricula + "|" + d); if (!J) continue;
    guarda(pis + "|" + J, m); guarda("g|" + J, m);
  }
  const tm = (t) => t ? +String(t).slice(0, 2) * 60 + +String(t).slice(3, 5) : null;
  const oficial = (J) => { const o = jornadas.get(J); if (!o) return null; const e = tm(o.entrada), sd = tm(o.saida), i1 = tm(o.intervalo_ini), i2 = tm(o.intervalo_fim);
    if (e == null || sd == null || sd <= e) return null; return i1 != null && i2 != null && i2 > i1 ? { n: 4, t: [e, i1, i2, sd], oficial: true } : { n: 2, t: [e, sd], oficial: true }; };
  const habitual = new Map();
  const horario = (pis, J) => {
    const o = oficial(J); if (o) return o;
    for (const k of [pis + "|" + J, "g|" + J]) {
      if (!habitual.has(k)) { const a = amostras.get(k); let h = null; if (a) { const n = a[4].length >= a[2].length ? 4 : 2; if (a[n].length >= 5) h = { n, t: Array.from({ length: n }, (_, i) => mediana(a[n].map((x) => x[i]))), daPessoa: k[0] !== "g" }; } habitual.set(k, h); }
      if (habitual.get(k)) return habitual.get(k);
    }
    return null;
  };
  const lista = [];
  const mais = (tipo, pis, d, detalhe) => lista.push({ tipo, f: porPis.get(pis), d, detalhe });
  for (const [pis, ds] of dias) for (const d of [...ds.keys()].sort()) {
    if (d < D.mesIni) continue;
    const m = ds.get(d); if (noturno(m)) continue;
    const dAnt = soma(d, -1), mAnt = ds.get(dAnt);
    if (mAnt && !noturno(mAnt)) { const desc = 1440 - mAnt[mAnt.length - 1] + m[0]; if (desc < 660) mais("inter", pis, d, `Descanso de ${dur(desc)} entre a saída de ${dataBR(dAnt).slice(0, 5)} às ${hm(mAnt[mAnt.length - 1])} e a entrada às ${hm(m[0])} (mínimo de 11h)`); }
    if (d === hoje || m.length % 2) continue;
    let trab = 0, intervalo = 0;
    for (let i = 0; i < m.length; i += 2) { trab += m[i + 1] - m[i]; if (i + 2 < m.length) intervalo = Math.max(intervalo, m[i + 2] - m[i + 1]); }
    if (trab > 360 && intervalo < MIN_INTERVALO - 5) mais("intra", pis, d, (m.length === 2 ? "Sem intervalo registrado" : `Intervalo de ${dur(intervalo)}`) + ` em ${dur(trab)} trabalhadas (mínimo de ${dur(MIN_INTERVALO)})`);
    const J = escala.get(porPis.get(pis).matricula + "|" + d), h = J ? horario(pis, J) : null;
    if (!h) continue;
    const previsto = h.t[h.n - 1] - h.t[0] - (h.n === 4 ? h.t[2] - h.t[1] : 0), extra = trab - previsto;
    if (extra > 120) mais("extra", pis, d, `${dur(extra)} além da jornada ${h.oficial ? "oficial" : "habitual"} de ${dur(previsto)} (trabalhou ${dur(trab)})`);
    if (h.oficial || m.length === h.n) {
      const dE = Math.round(m[0] - h.t[0]), dS = Math.round(m[m.length - 1] - h.t[h.n - 1]);
      if (Math.abs(dE) > 5 || Math.abs(dS) > 5 || Math.abs(dE) + Math.abs(dS) > 10) {
        const txt = (x, nome, ref) => x === 0 ? "" : `${nome} ${dur(x)} ${x > 0 ? "depois" : "antes"} das ${hm(ref)}`;
        mais("tol", pis, d, [txt(dE, "entrada", h.t[0]), txt(dS, "saída", h.t[h.n - 1])].filter(Boolean).join("; ") + ` - ${Math.abs(dE) + Math.abs(dS)} min no dia` + (h.oficial ? " (horário oficial)" : h.daPessoa ? "" : " (horário da escala)"));
      }
    }
  }
  return { lista, temEscala: escala.size > 0 };
}

// Monta tudo o que vai no relatório: indicadores (cartões) e blocos (tabelas).
function montar(D, hoje) {
  const dia = D.dia, ds = deIso(dia).getUTCDay();
  const porPis = new Map(D.func.map((f) => [f.pis, f]));
  const ativos = D.func.filter((f) => f.ativo);
  const quem = (pis) => porPis.get(pis) || { pis, nome: "PIS " + pis + " (não cadastrado)", departamento: "", cargo: "", ativo: false };
  const pessoaDia = new Map(), usoAparelho = new Map(), aparelhosDia = new Map(), local = new Map();
  for (const b of D.bat) {
    const h = String(b.hora).slice(0, 5), k = b.pis + "|" + b.data;
    if (!pessoaDia.has(k)) pessoaDia.set(k, []); pessoaDia.get(k).push(h);
    if (b.nrep && b.data >= D.mesIni) { if (!usoAparelho.has(b.nrep)) usoAparelho.set(b.nrep, new Set()); usoAparelho.get(b.nrep).add(b.pis); }
    if (b.nrep) { if (!aparelhosDia.has(k)) aparelhosDia.set(k, new Set()); aparelhosDia.get(k).add(b.nrep); }
    if (b.lat != null && b.lng != null) local.set(k + "|" + h, [b.lat, b.lng]);
  }
  const origem = (pis) => { const ap = aparelhosDia.get(pis + "|" + dia); if (!ap) return "-"; let comp = false, cel = false; for (const n of ap) { if ((usoAparelho.get(n) || new Set()).size > 1) comp = true; else cel = true; } return [comp ? "ponto compartilhado" : "", cel ? "celular" : ""].filter(Boolean).join(" + "); };
  const casaDe = new Map(D.enderecos.filter((e) => e.lat != null && e.lng != null).map((e) => [e.matricula, e]));
  const onde = (f, hs) => { const e = casaDe.get(f.matricula); if (!e) return ""; let casa = false, rota = false; for (const h of hs) { const ll = local.get(f.pis + "|" + dia + "|" + h); if (!ll) continue; if (metros(e.lat, e.lng, ll[0], ll[1]) <= D.raio) casa = true; else rota = true; } return casa && rota ? "em casa e em rota" : casa ? "em casa" : rota ? "em rota" : ""; };

  // ---- o dia
  const pisDoDia = [...pessoaDia.keys()].filter((k) => k.slice(-10) === dia).map((k) => k.slice(0, -11));
  const bateram = pisDoDia.map((pis) => { const f = quem(pis), hs = pessoaDia.get(pis + "|" + dia); return { f, hs, t: trabDia(hs) }; })
    .sort((x, y) => x.hs[0].localeCompare(y.hs[0]) || x.f.nome.localeCompare(y.f.nome, "pt"));
  const bateu = new Set(pisDoDia);
  const ativosQueBateram = ativos.filter((f) => bateu.has(f.pis)).length;
  const naoBateram = ativos.filter((f) => !bateu.has(f.pis));
  const batidasDia = bateram.reduce((s, x) => s + x.hs.length, 0);
  const impares = bateram.filter((x) => x.hs.length % 2);
  const trabTotal = bateram.reduce((s, x) => s + ((x.t && x.t.min) || 0), 0), comTrab = bateram.filter((x) => x.t && x.t.min).length;
  const afast = new Map(D.afast.map((x) => [x.matricula, x.motivo || "afastamento"]));
  const avisado = new Map(D.alertas.map((x) => [x.pis, String(x.entrada_prevista || "").slice(0, 5)]));
  const temOnde = casaDe.size > 0;
  const emCasa = bateram.filter((x) => /em casa/.test(onde(x.f, x.hs))).length;

  // ---- alertas legais
  const L = legais(D, pessoaDia, porPis, hoje);
  const NOME = { inter: "Interjornada", intra: "Intrajornada", extra: "Mais de 2h extras", tol: "Tolerância excedida" };
  const doDia = L.lista.filter((x) => x.d === dia).sort((x, y) => "inter intra extra tol".indexOf(x.tipo) - "inter intra extra tol".indexOf(y.tipo) || x.f.nome.localeCompare(y.f.nome, "pt"));
  const cont = (lista, t) => lista.filter((x) => x.tipo === t).length;
  const doMes = L.lista.filter((x) => x.d <= dia);

  // ---- semana e mês
  const horas = ativos.map((f) => {
    let sem = 0, mes = 0, dias = 0, falha = 0;
    for (let d = D.semIni < D.mesIni ? D.semIni : D.mesIni; d <= dia; d = soma(d, 1)) {
      const t = trabDia(pessoaDia.get(f.pis + "|" + d)); if (!t || t.min == null) continue;
      if (d >= D.semIni) sem += t.min;
      if (d >= D.mesIni) { mes += t.min; dias++; if (t.parcial) falha++; }
    }
    return { f, t: trabDia(pessoaDia.get(f.pis + "|" + dia)), sem, mes, dias, falha };
  }).filter((x) => x.dias || x.sem).sort((x, y) => y.sem - x.sem || y.mes - x.mes || x.f.nome.localeCompare(y.f.nome, "pt"));
  const acima44 = horas.filter((x) => x.sem > LIMITE_SEMANA).length;
  let imparesMes = 0;
  for (const [k, hs] of pessoaDia) { const d = k.slice(-10); if (d >= D.mesIni && d <= dia && hs.length % 2) imparesMes++; }

  // ---- totais do mês (Ahgora)
  const res = new Map(); for (const r of D.res) { if (!res.has(r.matricula)) res.set(r.matricula, {}); res.get(r.matricula)[r.nome] = r.valor; }
  let heMes = 0, comHE = 0, excesso = 0, posMes = 0, saldoNeg = 0, saldoNegTot = 0, ocorr = 0;
  const linhasMes = [];
  for (const f of ativos) {
    const r = res.get(f.matricula); if (!r) continue;
    const acha = (re) => { for (const n in r) if (re.test(n) && !/\(dias\)/i.test(n)) return r[n]; return null; };
    let he = 0; for (const n in r) if (/^hora extra/i.test(n) && !/\(dias\)/i.test(n)) he += minutos(r[n]) || 0;
    const saldo = minutos(acha(/^saldo$/i)), pos = minutos(acha(/^horas mensais positivas$/i)) || 0, falta = acha(/^falta/i), atraso = acha(/^atraso/i), dsr = acha(/^dsr descontado$/i);
    heMes += he; posMes += pos; if (he > 0) comHE++; if (he > LIMITE_HE_MES) excesso++;
    if ((saldo || 0) < 0) { saldoNeg++; saldoNegTot += saldo; }
    if (falta || atraso || dsr) ocorr++;
    if (he > LIMITE_HE_MES || (saldo || 0) < 0 || falta || atraso || dsr) linhasMes.push({ f, he, saldo, falta, atraso, dsr });
  }
  linhasMes.sort((x, y) => y.he - x.he || (x.saldo || 0) - (y.saldo || 0) || x.f.nome.localeCompare(y.f.nome, "pt"));

  const pct = ativos.length ? Math.round(ativosQueBateram / ativos.length * 100) : 0;
  const kpis = [
    ["Funcionários ativos", int(ativos.length), "todos os departamentos"],
    ["Bateram ponto", int(ativosQueBateram), `${pct}% dos ativos - ${int(batidasDia)} batida(s)`],
    ["Sem batida", int(naoBateram.length), "inclui folgas e afastados"],
    ["Horas trabalhadas no dia", fmtH(trabTotal), comTrab ? `média de ${fmtH(Math.round(trabTotal / comTrab))} por pessoa` : "sem batidas"],
    ["Batidas ímpares no dia", int(impares.length), "marcação faltando para ajustar"],
    ["Alertas legais no dia", int(doDia.filter((x) => x.tipo !== "tol").length), `${cont(doDia, "inter")} interjornada - ${cont(doDia, "intra")} intrajornada - ${cont(doDia, "extra")} acima de 2h extras`],
    ["Fora da tolerância no dia", L.temEscala ? int(cont(doDia, "tol")) : "-", L.temEscala ? "mais de 5 min por marcação ou 10 no dia" : "escala do mês não carregada"],
    ["Acima de 44h na semana", int(acima44), `de ${dataBR(D.semIni).slice(0, 5)} a ${dataBR(dia).slice(0, 5)}`],
    ["Hora extra lançada no mês", fmtH(heMes), `${comHE} funcionário(s) - ${excesso} acima de 20h`],
    ["Banco de horas negativo", int(saldoNeg), saldoNeg ? fmtH(saldoNegTot) + " somados" : "ninguém com saldo negativo"],
    ...(temOnde ? [["Bateram em casa", int(emCasa), `até ${D.raio} m do endereço cadastrado`]] : []),
  ];

  const blocos = [];
  const graves = doDia.filter((x) => x.tipo !== "tol"), tols = doDia.filter((x) => x.tipo === "tol");
  blocos.push({ titulo: `Alertas legais de ${dataBR(dia)} (${graves.length})`, cab: ["Funcionário", "Departamento", "Alerta", "Detalhe"],
    linhas: graves.map((x) => [x.f.nome, x.f.departamento || "-", NOME[x.tipo], x.detalhe]), vazio: "Nenhum alerta de interjornada, intrajornada ou de mais de 2h extras neste dia.", larguras: { 0: 170, 1: 100, 2: 100 } });
  blocos.push({ titulo: `Batidas ímpares de ${dataBR(dia)} (${impares.length})`, cab: ["Funcionário", "Departamento", "Batidas", "Qtd."],
    linhas: impares.map((x) => [x.f.nome, x.f.departamento || "-", x.hs.join(" - "), String(x.hs.length)]), vazio: "Nenhuma batida ímpar neste dia." });
  if (L.temEscala) blocos.push({ titulo: `Fora da tolerância em ${dataBR(dia)} (${tols.length})`, cab: ["Funcionário", "Departamento", "Diferença para o horário"],
    linhas: tols.map((x) => [x.f.nome, x.f.departamento || "-", x.detalhe]), vazio: "Ninguém fora da tolerância neste dia.", larguras: { 0: 190, 1: 110 },
    nota: "Tolerância legal (CLT, art. 58, § 1º): 5 minutos por marcação e 10 minutos no dia. Comparado com o horário oficial da jornada, quando cadastrado, ou com o horário habitual." });
  blocos.push({ titulo: `Quem não bateu (${naoBateram.length})`, cab: ["Funcionário", "Departamento", "Cargo", "Observação"],
    linhas: naoBateram.map((f) => [f.nome, f.departamento || "-", f.cargo || "-", [afast.has(f.matricula) ? "Afastado: " + afast.get(f.matricula) : "", avisado.has(f.pis) ? "Aviso de falta de batida enviado" + (avisado.get(f.pis) ? " (entrada prevista " + avisado.get(f.pis) + ")" : "") : ""].filter(Boolean).join("; ")]),
    vazio: "Todos os funcionários ativos bateram ponto.", nota: "Sem batida não quer dizer falta: folgas e escalas não entram nesta lista." });
  blocos.push({ titulo: `Quem bateu (${bateram.length})`, cab: ["Funcionário", "Departamento", "Batidas", "Origem", ...(temOnde ? ["Onde bateu"] : []), "Trabalhado", "Situação"],
    linhas: bateram.map((x) => [x.f.nome + (x.f.ativo || !porPis.has(x.f.pis) ? "" : " (demitido)"), x.f.departamento || "-", x.hs.join(" - "), origem(x.f.pis), ...(temOnde ? [onde(x.f, x.hs) || "-"] : []), txtTrab(x.t), x.hs.length % 2 ? "ímpar" : "ok"]),
    vazio: "Nenhuma batida neste dia." });
  blocos.push({ titulo: `Horas trabalhadas até ${dataBR(dia)} (${horas.length} funcionários${acima44 ? ` - ${acima44} acima de 44h na semana` : ""})`,
    cab: ["Funcionário", "Departamento", "No dia", "Na semana", "No mês", "Dias", "Média por dia", "Marcação faltando"],
    linhas: horas.map((x) => [x.f.nome, x.f.departamento || "-", txtTrab(x.t), fmtH(x.sem) + (x.sem > LIMITE_SEMANA ? " (acima de 44h)" : ""), fmtH(x.mes), String(x.dias), x.dias ? fmtH(Math.round(x.mes / x.dias)) : "-", x.falha ? x.falha + " dia(s)" : ""]),
    vazio: "Nenhuma batida no mês.", nota: `Semana de ${dataBR(D.semIni).slice(0, 5)} a ${dataBR(dia).slice(0, 5)}. Calculado pelas batidas, aos pares; quem não bate o intervalo tem o intervalo contado como trabalhado; jornada que vira a noite não é somada.` });
  blocos.push({ titulo: `Mês de ${dia.slice(5, 7)}/${dia.slice(0, 4)} até ${dataBR(dia)}`, cab: ["Indicador", "Valor", "Como ler"],
    linhas: [
      ["Batidas ímpares", int(imparesMes), "dias de funcionário com marcação faltando"],
      ["Interjornada", int(cont(doMes, "inter")), "descansos menores que 11h entre um dia e outro"],
      ["Intrajornada", int(cont(doMes, "intra")), "dias com mais de 6h sem o intervalo mínimo"],
      ["Mais de 2h extras no mesmo dia", L.temEscala ? int(cont(doMes, "extra")) : "-", "comparado com a jornada oficial ou habitual"],
      ["Dias fora da tolerância", L.temEscala ? int(cont(doMes, "tol")) : "-", "mais de 5 min por marcação ou 10 min no dia (CLT, art. 58, § 1º)"],
      ["Hora extra lançada", fmtH(heMes), `${comHE} funcionário(s); ${excesso} acima de 20h`],
      ["Horas além do previsto", fmtH(posMes), "horas mensais positivas (banco de horas + hora extra)"],
      ["Banco de horas negativo", int(saldoNeg), saldoNeg ? fmtH(saldoNegTot) + " somados" : "-"],
      ["Faltas e atrasos", int(ocorr), "funcionários com falta, atraso ou DSR descontado"],
    ], nota: "Hora extra, banco e faltas vêm dos totais do Ahgora na última atualização, e não apenas até o dia do relatório." });
  if (linhasMes.length) blocos.push({ titulo: `Funcionários com pendência no mês (${linhasMes.length})`, cab: ["Funcionário", "Departamento", "Hora extra", "Saldo do banco", "Faltas", "Atrasos", "DSR descontado"],
    linhas: linhasMes.map((x) => [x.f.nome, x.f.departamento || "-", x.he ? fmtH(x.he) + (x.he > LIMITE_HE_MES ? " (excesso)" : "") : "-", fmtH(x.saldo), x.falta || "-", x.atraso || "-", x.dsr || "-"]),
    nota: "Entram aqui: hora extra acima de 20h no mês, saldo de banco negativo, falta, atraso ou DSR descontado." });
  const H = D.hist.filter((h) => h.batidas);
  if (H.length) blocos.push({ titulo: "Últimos meses", cab: ["Indicador", ...D.hist.map((h) => MESES[+h.mes.slice(5) - 1] + "/" + h.mes.slice(2, 4))],
    linhas: [
      ["Batidas ímpares", ...D.hist.map((h) => h.batidas ? int(h.impares) : "-")],
      ["Hora extra lançada", ...D.hist.map((h) => h.com_totais ? int(Math.round((h.he_min || 0) / 60)) + "h" : "-")],
      ["Horas além do previsto (banco + hora extra)", ...D.hist.map((h) => h.com_totais ? int(Math.round((h.pos_min || 0) / 60)) + "h" : "-")],
      ["Interjornada", ...D.hist.map((h) => h.batidas ? int(h.inter) : "-")],
      ["Intrajornada", ...D.hist.map((h) => h.batidas ? int(h.intra) : "-")],
    ], nota: "O mês atual vai até a última atualização. Interjornada e intrajornada contam só funcionários hoje ativos." });

  const titulo = `Controle de ponto - ${DIAS[ds]}, ${dataBR(dia)}`;
  const resumo = { dia, ativos: ativos.length, bateram: ativosQueBateram, sem_batida: naoBateram.length, batidas: batidasDia, impares: impares.length,
    horas_dia: fmtH(trabTotal), inter: cont(doDia, "inter"), intra: cont(doDia, "intra"), extra: cont(doDia, "extra"), tol: L.temEscala ? cont(doDia, "tol") : null, acima44 };
  return { titulo, kpis, blocos, resumo };
}

// ---------------------------------------------------------------- PDF (mesmo desenho da exportação da tela)
function gerarPdf(R, gerado) {
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4", compress: true });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 32;
  const VINHO = [122, 31, 43], TINTA = [27, 34, 48], MUDO = [100, 112, 127], LINHA = [225, 230, 237];
  const limpo = (t) => String(t == null ? "" : t).replace(/[^\x20-\xFF]/g, "").replace(/\s+/g, " ").trim(); // a fonte padrão do PDF só tem Latin-1
  doc.setFillColor(...VINHO); doc.rect(0, 0, W, 54, "F");
  doc.setTextColor(255); doc.setFont("helvetica", "bold"); doc.setFontSize(16); doc.text(limpo(R.titulo), M, 26);
  doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.text("Relatório diário - TOTVS RH Ponto (Ahgora)", M, 42);
  doc.text(limpo(EMPRESA), W - M, 26, { align: "right" });
  doc.setTextColor(...MUDO); doc.setFontSize(9); doc.text(limpo("Gerado em " + gerado), M, 72);
  let y = 84;
  const porLinha = 5, larg = (W - 2 * M - (porLinha - 1) * 8) / porLinha;
  R.kpis.forEach((k, i) => {
    const x = M + (i % porLinha) * (larg + 8), yy = y + Math.floor(i / porLinha) * 52;
    doc.setDrawColor(...LINHA); doc.setFillColor(250, 251, 252); doc.roundedRect(x, yy, larg, 44, 5, 5, "FD");
    doc.setTextColor(...MUDO); doc.setFont("helvetica", "normal"); doc.setFontSize(7); doc.text(limpo(k[0]).toUpperCase(), x + 8, yy + 12);
    doc.setTextColor(...TINTA); doc.setFont("helvetica", "bold"); doc.setFontSize(13); doc.text(limpo(k[1]), x + 8, yy + 28, { maxWidth: larg - 16 });
    doc.setTextColor(...MUDO); doc.setFont("helvetica", "normal"); doc.setFontSize(6.5); doc.text(limpo(k[2]), x + 8, yy + 38, { maxWidth: larg - 16 });
  });
  y += Math.ceil(R.kpis.length / porLinha) * 52 + 6;
  for (const b of R.blocos) {
    if (y > H - 110) { doc.addPage(); y = M; }
    doc.setTextColor(...TINTA); doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.text(limpo(b.titulo), M, y + 10);
    const corpo = b.linhas.length ? b.linhas.map((r) => r.map(limpo)) : [[{ content: limpo(b.vazio || "Sem dados."), colSpan: b.cab.length, styles: { textColor: MUDO } }]];
    const colunas = {}; for (const i in (b.larguras || {})) colunas[i] = { cellWidth: b.larguras[i] };
    autoTable(doc, {
      startY: y + 18, margin: { left: M, right: M, bottom: 30 }, theme: "plain",
      head: [b.cab.map((h) => limpo(h).toUpperCase())], body: corpo, columnStyles: colunas,
      styles: { font: "helvetica", fontSize: 8, cellPadding: { top: 4, bottom: 4, left: 6, right: 6 }, textColor: TINTA, lineColor: LINHA, lineWidth: { bottom: 0.5 }, overflow: "linebreak" },
      headStyles: { fillColor: [243, 245, 248], textColor: MUDO, fontSize: 7, fontStyle: "bold" },
      didParseCell: (x) => { const v = typeof x.cell.raw === "string" ? x.cell.raw : ""; if (x.section === "body" && /^-\d|\(acima de 44h\)|\(excesso\)|^ímpar$/.test(v)) x.cell.styles.textColor = [179, 38, 30]; },
    });
    y = doc.lastAutoTable.finalY + 6;
    if (b.nota) { doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(...MUDO); const linhas = doc.splitTextToSize(limpo(b.nota), W - 2 * M); if (y + linhas.length * 9 > H - 30) { doc.addPage(); y = M; } doc.text(linhas, M, y + 8); y += linhas.length * 9 + 2; }
    y += 14;
  }
  const paginas = doc.getNumberOfPages();
  for (let i = 1; i <= paginas; i++) { doc.setPage(i); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(...MUDO); doc.text(`Página ${i} de ${paginas}`, W - M, H - 14, { align: "right" }); doc.text(limpo(R.titulo + " - " + gerado), M, H - 14); }
  return new Uint8Array(doc.output("arraybuffer"));
}

// Corpo do e-mail: os indicadores do dia; o detalhe vai no PDF anexo.
function corpoEmail(R, gerado) {
  const linhas = R.kpis.map((k) => `<tr><td style="padding:6px 12px 6px 0;color:#64707f;font-size:13px">${esc(k[0])}</td><td style="padding:6px 12px 6px 0;font-size:15px;font-weight:700;color:#1b2230;white-space:nowrap">${esc(k[1])}</td><td style="padding:6px 0;color:#64707f;font-size:12px">${esc(k[2])}</td></tr>`).join("");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#1b2230;max-width:680px">
    <div style="background:#7a1f2b;color:#fff;padding:14px 18px;border-radius:8px 8px 0 0"><div style="font-size:18px;font-weight:700">${esc(R.titulo)}</div><div style="font-size:12px;opacity:.9">Relatório diário do controle de ponto - ${esc(EMPRESA)}</div></div>
    <div style="border:1px solid #e1e6ed;border-top:0;padding:14px 18px;border-radius:0 0 8px 8px">
      <table style="border-collapse:collapse;width:100%">${linhas}</table>
      <p style="font-size:13px;margin:14px 0 0">O relatório completo está no PDF em anexo: alertas legais, batidas ímpares, quem bateu e quem não bateu, horas trabalhadas no dia, na semana e no mês, e os indicadores dos últimos meses.</p>
      <p style="font-size:11px;color:#64707f;margin:10px 0 0">Gerado em ${esc(gerado)}. Mensagem automática do sistema Mix Clientes; contém dados de funcionários, não encaminhe para fora da empresa.</p>
    </div></div>`;
  const texto = R.titulo + "\n\n" + R.kpis.map((k) => `${k[0]}: ${k[1]} (${k[2]})`).join("\n") + "\n\nO relatório completo está no PDF em anexo.\nGerado em " + gerado + ".";
  return { html, texto };
}

function base64(bytes) { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); }
const emailOk = (e) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(e);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const admin = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"));
  const registrar = (status) => admin.from("ponto_config").update({ relatorio_ultimo: new Date().toISOString(), relatorio_status: String(status).slice(0, 300) }).eq("id", 1);
  let enviando = false;
  try {
    // ---- quem está chamando
    const recebido = req.headers.get("x-cron-secret") || "";
    const { data: cfg, error: ec } = await admin.from("ponto_config").select("cron_token, relatorio_ativo, relatorio_emails, relatorio_remetente").eq("id", 1).maybeSingle();
    if (ec || !cfg) return json({ erro: "Configuração do relatório não encontrada. Execute o schema_ponto.sql." }, 500);
    let viaCron = false;
    if (recebido) { const segredo = Deno.env.get("PONTO_CRON_SECRET"); viaCron = (!!segredo && recebido === segredo) || (!!cfg.cron_token && recebido === cfg.cron_token); }
    if (!viaCron) {
      const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: u, error: eu } = await admin.auth.getUser(token);
      if (eu || !u?.user) return json({ erro: "Sessão inválida." }, 401);
      const { data: perfil } = await admin.from("profiles").select("role, permissoes").eq("id", u.user.id).maybeSingle();
      const gestor = !!perfil && (perfil.role === "admin" || (Array.isArray(perfil.permissoes) && perfil.permissoes.includes("ponto")));
      if (!gestor) return json({ erro: "Disponível só para quem administra o ponto." }, 403);
    }
    let corpo = {};
    try { corpo = await req.json(); } catch (_) { /* sem corpo */ }
    const modo = corpo.modo === "previa" ? "previa" : "enviar";
    const hoje = hojeRecife();
    const dia = /^\d{4}-\d{2}-\d{2}$/.test(corpo.data || "") && corpo.data <= hoje ? corpo.data : soma(hoje, -1);
    if (modo === "enviar" && viaCron && !cfg.relatorio_ativo) return json({ ok: true, pulado: "Envio automático desligado." });

    const D = await lerDados(admin, dia);
    const R = montar(D, hoje);
    const gerado = new Date().toLocaleString("pt-BR", { timeZone: "America/Recife", dateStyle: "short", timeStyle: "short" });
    const pdf = gerarPdf(R, gerado);
    const nome = `ponto_${dia}.pdf`;
    if (modo === "previa") return json({ ok: true, nome, resumo: R.resumo, pdf_base64: base64(pdf) });

    // ---- envio
    enviando = true;
    const para = [...new Set((cfg.relatorio_emails || []).map((e) => String(e).trim().toLowerCase()).filter(emailOk))];
    if (!para.length) throw new Error("Nenhum destinatário cadastrado para o relatório.");
    const senha = Deno.env.get("SMTP_SENHA");
    if (!senha) throw new Error("Segredo SMTP_SENHA não cadastrado na função ponto-relatorio.");
    const remetente = (cfg.relatorio_remetente || "").trim();
    if (!emailOk(remetente)) throw new Error("Remetente do relatório não cadastrado.");
    const porta = Number(Deno.env.get("SMTP_PORTA")) || 465;
    const transporte = nodemailer.createTransport({
      host: Deno.env.get("SMTP_HOST") || "email-ssl.com.br", port: porta, secure: porta === 465,
      auth: { user: Deno.env.get("SMTP_USUARIO") || remetente, pass: senha },
      connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 40000,
    });
    const { html, texto } = corpoEmail(R, gerado);
    const info = await transporte.sendMail({
      from: { name: "Controle de ponto - " + EMPRESA, address: remetente }, to: para,
      subject: R.titulo, text: texto, html,
      attachments: [{ filename: nome, content: pdf, contentType: "application/pdf" }],
    });
    const recusados = (info.rejected || []).map(String);
    await registrar(`ok: relatório de ${dataBR(dia)} enviado para ${para.length - recusados.length} destinatário(s)` + (recusados.length ? `; recusados: ${recusados.join(", ")}` : ""));
    return json({ ok: true, dia, enviados: para.filter((e) => !recusados.includes(e)), recusados, resumo: R.resumo });
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    if (enviando) await registrar("erro: " + msg);
    return json({ erro: msg }, 500);
  }
});
