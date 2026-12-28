// Edge Function "ponto-sync": lê o webservice SOAP do Ahgora (TOTVS RH Ponto)
// e grava nas tabelas ponto_* do Supabase.
//
// Segredos (Supabase > Edge Functions > Secrets):
//   AHGORA_SOAP_KEY     chave SOAP do Pontoweb (obrigatório)
//   PONTO_CRON_SECRET   opcional; o agendador normalmente usa o token de ponto_config
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já existem no ambiente da função.
//
// Quem pode chamar: o administrador ou um usuário com a rotina "ponto" (botões da tela), ou o
// agendador (pg_cron), com o cabeçalho x-cron-secret igual a ponto_config.cron_token.
//
// Modos (corpo {"modo": ...}):
//   rapido    funcionários + batidas de hoje + alertas de quem não bateu (segundos)
//   completo  mês inteiro: batidas, totais por funcionário e afastamentos (~1 min)
//   escala    escala do mês, aos poucos (o Ahgora leva ~2 s por funcionário)
import { createClient } from "npm:@supabase/supabase-js@2";

const WS = "https://www.ahgora.com.br/ws";
const ENDPOINT = WS + "/pontoweb.php";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const xmlEsc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const xmlDec = (s) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, "&");
const blocos = (xml, nome) =>
  [...xml.matchAll(new RegExp(`<${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</${nome}>`, "g"))].map((m) => m[1]);
const campo = (bloco, nome) => {
  const m = bloco.match(new RegExp(`<${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</${nome}>`));
  return m ? xmlDec(m[1]).trim() : "";
};

const soap = (op, params) => soapXml(op, Object.entries(params).map(([k, v]) => `<${k}>${xmlEsc(v)}</${k}>`).join(""));

async function soapXml(op, corpo) {
  const env = `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ws="${WS}"><soapenv:Body><ws:${op}>${corpo}</ws:${op}></soapenv:Body></soapenv:Envelope>`;
  const r = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: `"${ENDPOINT}/${op}"` },
    body: env,
  });
  const txt = await r.text();
  const falha = campo(txt, "faultstring");
  if (!r.ok || falha) throw new Error(`Ahgora ${op}: ${falha || "HTTP " + r.status}`);
  return txt;
}

const p2 = (n) => String(n).padStart(2, "0");
// "Agora" no horário de Recife (UTC-3, sem horário de verão).
const agoraRecife = () => new Date(Date.now() - 3 * 3600 * 1000);

async function emLotes(itens, tamanho, fn) {
  for (let i = 0; i < itens.length; i += tamanho) await fn(itens.slice(i, i + tamanho));
}

// Grava em lotes; qualquer erro interrompe a sincronização.
async function gravar(admin, tabela, linhas, conflito, tamanho = 1000) {
  await emLotes(linhas, tamanho, async (l) => {
    const { error } = await admin.from(tabela).upsert(l, { onConflict: conflito });
    if (error) throw new Error(`${tabela}: ${error.message}`);
  });
}

async function lerFuncionarios(chave) {
  const xf = await soap("obterFuncionarios", { hash: chave, mostrar_demitidos: "true" });
  const porPis = new Map();
  for (const b of blocos(xf, "funcionario")) {
    const pis = campo(b, "pis");
    if (!pis) continue;
    const demissao = campo(b, "dataDemissao");
    const f = {
      pis, matricula: campo(b, "matricula"), nome: campo(b, "nome"), departamento: campo(b, "departamento"),
      cargo: campo(b, "cargo"), admissao: campo(b, "dataAdmissao"), demissao, ativo: !demissao,
      atualizado_em: new Date().toISOString(),
    };
    const ja = porPis.get(pis);
    if (!ja || (f.ativo && !ja.ativo)) porPis.set(pis, f); // se o PIS repetir, fica o cadastro ativo
  }
  return [...porPis.values()];
}

async function lerBatidas(chave, datai, dataf) { // datas em DDMMAAAA
  const xb = await soap("obterBatidas", { empresa: chave, datai, dataf });
  const vistas = new Set();
  const batidas = [];
  for (const b of blocos(xb, "DadosBatida")) {
    const pis = campo(b, "PIS"), d = campo(b, "Data"), h = campo(b, "Hora");
    if (!pis || d.length !== 8 || h.length < 4) continue;
    const lat = parseFloat(campo(b, "Latitude")), lng = parseFloat(campo(b, "Longitude"));
    const temLocal = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0);
    const linha = {
      pis, data: `${d.slice(4)}-${d.slice(2, 4)}-${d.slice(0, 2)}`, hora: `${h.slice(0, 2)}:${h.slice(2, 4)}:00`, nsr: campo(b, "NSR"),
      lat: temLocal ? lat : null, lng: temLocal ? lng : null, nrep: campo(b, "NREP") || null,
    };
    const k = linha.pis + linha.data + linha.hora;
    if (vistas.has(k)) continue; // o relógio às vezes manda a mesma batida duas vezes
    vistas.add(k);
    batidas.push(linha);
  }
  return batidas;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const admin = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"));
  const registrar = (campos) => admin.from("ponto_sync").update(campos).eq("id", 1);
  let modo = "rapido";
  try {
    // ---- quem está chamando
    const recebido = req.headers.get("x-cron-secret") || "";
    let viaCron = false;
    if (recebido) {
      const segredo = Deno.env.get("PONTO_CRON_SECRET");
      const { data: cfg } = await admin.from("ponto_config").select("cron_token").eq("id", 1).maybeSingle();
      viaCron = (!!segredo && recebido === segredo) || (!!cfg?.cron_token && recebido === cfg.cron_token);
    }
    if (!viaCron) {
      const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: u, error: eu } = await admin.auth.getUser(token);
      if (eu || !u?.user) return json({ erro: "Sessão inválida." }, 401);
      const { data: perfil } = await admin.from("profiles").select("role, permissoes").eq("id", u.user.id).maybeSingle();
      const gestor = !!perfil && (perfil.role === "admin" || (Array.isArray(perfil.permissoes) && perfil.permissoes.includes("ponto")));
      if (!gestor) return json({ erro: "Disponível só para quem administra o ponto." }, 403);
    }
    const chave = Deno.env.get("AHGORA_SOAP_KEY");
    if (!chave) return json({ erro: "Segredo AHGORA_SOAP_KEY não cadastrado na função." }, 500);

    // ---- modo e competência (mês/ano); padrão = mês atual em Recife
    let corpo = {};
    try { corpo = await req.json(); } catch (_) { /* sem corpo */ }
    modo = ["rapido", "completo", "escala"].includes(corpo.modo) ? corpo.modo : "rapido";
    const hoje = agoraRecife();
    const hojeIso = `${hoje.getUTCFullYear()}-${p2(hoje.getUTCMonth() + 1)}-${p2(hoje.getUTCDate())}`;
    const ano = Number(corpo.ano) || hoje.getUTCFullYear();
    const mes = Number(corpo.mes) || hoje.getUTCMonth() + 1;
    if (!(mes >= 1 && mes <= 12) || !(ano >= 2000 && ano <= 2100)) return json({ erro: "Mês ou ano inválido." }, 400);
    const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
    const competencia = `${ano}-${p2(mes)}-01`;
    const mesAtual = competencia === hojeIso.slice(0, 8) + "01";

    // =================================================================== ESCALA
    if (modo === "escala") {
      const inicio = Date.now();
      const { data: ativos, error: ea } = await admin.from("ponto_funcionarios").select("matricula").eq("ativo", true);
      if (ea) throw new Error(ea.message);
      const corte = new Date(Date.now() - 20 * 3600 * 1000).toISOString();
      const { data: emDia, error: ee } = await admin.from("ponto_escala").select("matricula").eq("data", competencia).gt("atualizado_em", corte);
      if (ee) throw new Error(ee.message);
      const feitos = new Set((emDia || []).map((r) => r.matricula));
      const fila = [...new Set((ativos || []).map((r) => r.matricula).filter(Boolean))].filter((m) => !feitos.has(m));
      let lidos = 0;
      const falhas = [];
      const trabalhador = async () => {
        while (fila.length && Date.now() - inicio < 100000) { // até ~100 s por chamada; o resto fica para a próxima
          const matricula = fila.shift();
          try {
            const corpoXml = `<empresa>${xmlEsc(chave)}</empresa><matriculas><matricula>${xmlEsc(matricula)}</matricula></matriculas><mes>${p2(mes)}</mes><ano>${ano}</ano>`;
            const xe = await soapXml("obterEscalaJornadaFuncionarios", corpoXml);
            const agora = new Date().toISOString();
            const linhas = [];
            for (const f of blocos(xe, "funcionario")) {
              const m = campo(f, "matricula") || matricula;
              for (const d of blocos(f, "dados")) {
                const data = campo(d, "data");
                if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) continue;
                linhas.push({ matricula: m, data, escala: campo(d, "escala"), jornada: campo(d, "jornada"), atualizado_em: agora });
              }
            }
            // sem escala no Ahgora: marca o 1º dia para não consultar de novo a cada rodada
            if (!linhas.some((l) => l.data === competencia)) linhas.push({ matricula, data: competencia, escala: null, jornada: null, atualizado_em: agora });
            await gravar(admin, "ponto_escala", linhas, "matricula,data");
            lidos++;
          } catch (e) { falhas.push(`${matricula}: ${e.message}`); }
        }
      };
      await Promise.all(Array.from({ length: 3 }, trabalhador));
      return json({ ok: true, modo, competencia, lidos, restantes: fila.length, falhas: falhas.slice(0, 3) });
    }

    // ============================================================ RÁPIDO / COMPLETO
    const funcionarios = await lerFuncionarios(chave);
    await gravar(admin, "ponto_funcionarios", funcionarios, "pis", 500);
    const ativos = funcionarios.filter((f) => f.ativo && f.matricula);

    // batidas: só hoje (rápido) ou o mês inteiro (completo). Sempre por upsert, nunca
    // apagando antes, para o alerta não enxergar um dia "vazio" no meio da gravação.
    const soHoje = modo === "rapido" && mesAtual;
    const dd = soHoje ? p2(hoje.getUTCDate()) : null;
    const batidas = await lerBatidas(chave, `${dd || "01"}${p2(mes)}${ano}`, `${dd || p2(ultimoDia)}${p2(mes)}${ano}`);
    await gravar(admin, "ponto_batidas", batidas, "pis,data,hora");

    const falhas = [];
    if (!soHoje) {
      // ---- afastamentos (lista inteira do Ahgora; guarda os que ainda importam)
      try {
        const xa = await soap("obterAfastamentos", { hash: chave });
        const agora = new Date().toISOString();
        const limite = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
        const porCod = new Map();
        for (const b of blocos(xa, "Afastamento")) {
          const cod = campo(b, "cod"), matricula = campo(b, "matricula");
          const ini = campo(b, "inicio").slice(0, 10), fim = campo(b, "fim").slice(0, 10);
          if (!cod || !matricula || !/^\d{4}-\d{2}-\d{2}$/.test(ini) || !/^\d{4}-\d{2}-\d{2}$/.test(fim) || fim < limite) continue;
          porCod.set(cod, { cod, matricula, motivo: campo(b, "motivo"), inicio: ini, fim, atualizado_em: agora });
        }
        await gravar(admin, "ponto_afastamentos", [...porCod.values()], "cod");
        // o que não veio nesta leitura foi removido no Ahgora
        if (porCod.size) {
          const { error } = await admin.from("ponto_afastamentos").delete().lt("atualizado_em", agora);
          if (error) throw new Error(error.message);
        }
      } catch (e) { falhas.push(`afastamentos: ${e.message}`); }

      // ---- totais apurados por funcionário ativo (10 chamadas por vez)
      const resultados = [];
      let i = 0, semTotais = 0;
      const trabalhador = async () => {
        while (i < ativos.length) {
          const f = ativos[i++];
          try {
            const xr = await soap("obterResultados", { empresa: chave, matricula: f.matricula, mes: p2(mes), ano: String(ano) });
            const nomes = new Set();
            for (const b of blocos(xr, "Resultado")) {
              const nome = campo(b, "nome");
              if (!nome || nomes.has(nome)) continue;
              nomes.add(nome);
              resultados.push({ matricula: f.matricula, competencia, nome, valor: campo(b, "valor") });
            }
          } catch (e) { semTotais++; if (semTotais <= 3) falhas.push(`${f.matricula}: ${e.message}`); }
        }
      };
      await Promise.all(Array.from({ length: 10 }, trabalhador));
      await gravar(admin, "ponto_resultados", resultados, "matricula,competencia,nome");
      if (semTotais) falhas.unshift(`${semTotais} funcionário(s) sem totais`);
    }

    // ---- alertas de quem não bateu (só faz sentido com as batidas de hoje recém-lidas)
    let alertas = 0;
    if (mesAtual) {
      const { data, error } = await admin.rpc("ponto_gerar_alertas");
      if (error) falhas.push(`alertas: ${error.message}`); else alertas = data || 0;
    }

    const agora = new Date().toISOString();
    const resumo = {
      ultimo_sync: agora, status: falhas.length ? "parcial" : "ok",
      mensagem: falhas.length ? falhas.slice(0, 4).join("; ").slice(0, 500) : null,
      funcionarios: ativos.length,
    };
    if (!soHoje) Object.assign(resumo, { ultimo_completo: agora, competencia, batidas: batidas.length });
    await registrar(resumo);
    return json({ ok: true, modo: soHoje ? "rapido" : "completo", batidas: batidas.length, alertas, status: resumo.status, mensagem: resumo.mensagem });
  } catch (e) {
    const mensagem = String(e?.message || e).slice(0, 500);
    if (modo !== "escala") await registrar({ ultimo_sync: new Date().toISOString(), status: "erro", mensagem });
    return json({ erro: mensagem }, 500);
  }
});
