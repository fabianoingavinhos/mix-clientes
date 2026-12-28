// Edge Function "ponto-sync": lê o webservice SOAP do Ahgora (TOTVS RH Ponto)
// e grava nas tabelas ponto_* do Supabase.
//
// Segredos (Supabase > Edge Functions > Secrets):
//   AHGORA_SOAP_KEY     chave SOAP do Pontoweb (obrigatório)
//   PONTO_CRON_SECRET   opcional, para a atualização automática (cabeçalho x-cron-secret)
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já existem no ambiente da função.
//
// Quem pode chamar: um usuário logado com perfil "admin" (botão "Atualizar agora"
// da tela) ou o agendador, com o cabeçalho x-cron-secret.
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

async function soap(op, params) {
  const corpo = Object.entries(params).map(([k, v]) => `<${k}>${xmlEsc(v)}</${k}>`).join("");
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const admin = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"));
  const registrar = (campos) => admin.from("ponto_sync").update({ ultimo_sync: new Date().toISOString(), ...campos }).eq("id", 1);
  try {
    // ---- quem está chamando
    const segredo = Deno.env.get("PONTO_CRON_SECRET");
    const viaCron = !!segredo && req.headers.get("x-cron-secret") === segredo;
    if (!viaCron) {
      const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: u, error: eu } = await admin.auth.getUser(token);
      if (eu || !u?.user) return json({ erro: "Sessão inválida." }, 401);
      const { data: perfil } = await admin.from("profiles").select("role").eq("id", u.user.id).maybeSingle();
      if (!perfil || perfil.role !== "admin") return json({ erro: "Disponível só para o administrador." }, 403);
    }
    const chave = Deno.env.get("AHGORA_SOAP_KEY");
    if (!chave) return json({ erro: "Segredo AHGORA_SOAP_KEY não cadastrado na função." }, 500);

    // ---- competência (mês/ano); padrão = mês atual em Recife
    let corpo = {};
    try { corpo = await req.json(); } catch (_) { /* sem corpo */ }
    const hoje = agoraRecife();
    const ano = Number(corpo.ano) || hoje.getUTCFullYear();
    const mes = Number(corpo.mes) || hoje.getUTCMonth() + 1;
    if (!(mes >= 1 && mes <= 12) || !(ano >= 2000 && ano <= 2100)) return json({ erro: "Mês ou ano inválido." }, 400);
    const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
    const competencia = `${ano}-${p2(mes)}-01`;
    const fimMes = `${ano}-${p2(mes)}-${p2(ultimoDia)}`;

    // ---- funcionários (ativos e demitidos, para dar nome a toda batida)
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
    const funcionarios = [...porPis.values()];
    await emLotes(funcionarios, 500, async (l) => {
      const { error } = await admin.from("ponto_funcionarios").upsert(l, { onConflict: "pis" });
      if (error) throw error;
    });

    // ---- batidas do mês
    const xb = await soap("obterBatidas", { empresa: chave, datai: `01${p2(mes)}${ano}`, dataf: `${p2(ultimoDia)}${p2(mes)}${ano}` });
    const vistas = new Set();
    const batidas = [];
    for (const b of blocos(xb, "DadosBatida")) {
      const pis = campo(b, "PIS"), d = campo(b, "Data"), h = campo(b, "Hora");
      if (!pis || d.length !== 8 || h.length < 4) continue;
      const linha = { pis, data: `${d.slice(4)}-${d.slice(2, 4)}-${d.slice(0, 2)}`, hora: `${h.slice(0, 2)}:${h.slice(2, 4)}:00`, nsr: campo(b, "NSR") };
      const k = linha.pis + linha.data + linha.hora;
      if (vistas.has(k)) continue; // o relógio às vezes manda a mesma batida duas vezes
      vistas.add(k);
      batidas.push(linha);
    }
    {
      const { error } = await admin.from("ponto_batidas").delete().gte("data", competencia).lte("data", fimMes);
      if (error) throw error;
    }
    await emLotes(batidas, 1000, async (l) => {
      const { error } = await admin.from("ponto_batidas").upsert(l, { onConflict: "pis,data,hora" });
      if (error) throw error;
    });

    // ---- totais apurados por funcionário ativo (6 chamadas por vez)
    const ativos = funcionarios.filter((f) => f.ativo && f.matricula);
    const resultados = [];
    const falhas = [];
    let i = 0;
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
        } catch (e) { falhas.push(`${f.matricula}: ${e.message}`); }
      }
    };
    await Promise.all(Array.from({ length: 6 }, trabalhador));
    {
      const { error } = await admin.from("ponto_resultados").delete().eq("competencia", competencia);
      if (error) throw error;
    }
    await emLotes(resultados, 1000, async (l) => {
      const { error } = await admin.from("ponto_resultados").upsert(l, { onConflict: "matricula,competencia,nome" });
      if (error) throw error;
    });

    const resumo = {
      status: falhas.length ? "parcial" : "ok",
      mensagem: falhas.length ? `${falhas.length} funcionário(s) sem totais: ${falhas.slice(0, 3).join("; ")}` : null,
      competencia, funcionarios: ativos.length, batidas: batidas.length,
    };
    await registrar(resumo);
    return json({ ok: true, ...resumo });
  } catch (e) {
    const mensagem = String(e?.message || e).slice(0, 500);
    await registrar({ status: "erro", mensagem });
    return json({ erro: mensagem }, 500);
  }
});
