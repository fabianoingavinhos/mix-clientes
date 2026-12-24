/* =====================================================================
   Tela "Cobrança e inadimplência" (app.html#cobranca).
   Lê os títulos em aberto (cobranca_titulos) e o movimento de 90 dias
   (cobranca_movimento) que o agente do Winthor mantém (rotina COB) e monta
   os indicadores, a régua de atraso, os alertas e a lista de cobrança.
   Carregado sob demanda pelo app.js, que passa as ferramentas em "ctx".
   A parte de cálculo (calcular) não usa a página: roda também no Node para teste.
   ===================================================================== */
(function (global) {
  const FAIXAS = [["av", "A vencer", 0], ["f7", "1 a 7 dias", 7], ["f15", "8 a 15 dias", 15], ["f30", "16 a 30 dias", 30], ["f60", "31 a 60 dias", 60],
    ["f90", "61 a 90 dias", 90], ["f180", "91 a 180 dias", 180], ["f365", "181 a 365 dias", 365], ["fmais", "Mais de 1 ano", Infinity]];
  const COR_FAIXA = { av: "#3b82f6", f7: "#eab308", f15: "#f59e0b", f30: "#f97316", f60: "#ef4444", f90: "#dc2626", f180: "#b91c1c", f365: "#7f1d1d", fmais: "#57534e" };
  const SITUACOES = [["todos", "Tudo em aberto"], ["vencidos", "Vencidos"], ["novos", "Entraram em atraso (3 dias)"], ["hoje", "Vencem hoje"], ["sem7", "Vencem em 7 dias"], ["avencer", "A vencer"]];
  const ALERTAS = [["critico", "🚨 Críticos: mais de 60 dias"], ["limite", "📈 Acima do limite de crédito"], ["bloq", "🔒 Bloqueados com saldo"]];
  const ORDENS = [["valor", "Maior valor"], ["antigo", "Mais antigo"], ["nome", "Nome"], ["qtd", "Mais títulos"]];
  const MINIMOS = [0, 500, 1000, 5000, 10000, 50000];
  const CRITICO_DIAS = 60, CRITICO_VALOR = 1000, NOVOS_DIAS = 3;

  const faixaDe = (dias) => dias <= 0 ? "av" : FAIXAS.find((f, i) => i > 0 && dias <= f[2])[0];
  const diaNum = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5);
  const semAcento = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const soma = (l, f = (x) => x.valor) => l.reduce((a, x) => a + (+f(x) || 0), 0);
  const filtrosPadrao = () => ({ sup: "", vend: "", cob: "", filial: "", sit: "vencidos", faixa: "", alerta: "", min: 0, antigos: false, busca: "", ordem: "valor", visao: "clientes", aberto: null, lim: 60 });

  // ---------------------------------------------------------------- cálculo (sem página)
  function calcular(titulos, mov, F, hoje) {
    const h = diaNum(hoje);
    const T = titulos.map((t) => ({ ...t, valor: +t.valor || 0, dias: h - diaNum(String(t.vencimento).slice(0, 10)) }));
    const opc = (lista, cod, nome) => { const m = new Map(); lista.forEach((x) => { if (x[cod] != null && x[cod] !== "") m.set(String(x[cod]), x[nome] || String(x[cod])); }); return [...m.entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1]), "pt-BR")); };
    const doSup = (x) => !F.sup || String(x.cod_supervisor) === String(F.sup), doVend = (x) => !F.vend || String(x.cod_vendedor) === String(F.vend);
    const opcoes = { sups: opc(T, "cod_supervisor", "supervisor"), vends: opc(T.filter(doSup), "cod_vendedor", "vendedor"), cobs: opc(T, "codcob", "cobranca"), filiais: opc(T, "filial", "filial") };
    const E = T.filter((x) => doSup(x) && doVend(x) && (!F.cob || String(x.codcob) === String(F.cob)) && (!F.filial || String(x.filial) === String(F.filial)));
    const antigos = E.filter((x) => x.dias > 365);
    const B = F.antigos ? E : E.filter((x) => x.dias <= 365);
    const venc = B.filter((x) => x.dias > 0);
    const cliDe = (l) => new Set(l.map((x) => x.codcli)).size;

    // por cliente, dentro do escopo (serve para a exposição x limite e para os alertas)
    const porCli = new Map();
    B.forEach((x) => {
      let c = porCli.get(x.codcli);
      if (!c) { c = { codcli: x.codcli, nome: x.cliente || "Cliente " + x.codcli, fantasia: x.fantasia, telefone: x.telefone, telefone2: x.telefone2, email: x.email, cidade: x.cidade, vendedor: x.vendedor, cod_vendedor: x.cod_vendedor, bloqueado: !!x.bloqueado, limite: +x.limite || 0, aberto: 0, vencido: 0, venc60: 0, maxDias: 0 }; porCli.set(x.codcli, c); }
      c.aberto += x.valor; if (x.dias > 0) { c.vencido += x.valor; if (x.dias > c.maxDias) c.maxDias = x.dias; if (x.dias > CRITICO_DIAS) c.venc60 += x.valor; }
      if (x.bloqueado) c.bloqueado = true;
    });
    const clientesBase = [...porCli.values()];
    const eCritico = (c) => c.venc60 >= CRITICO_VALOR, eLimite = (c) => c.limite > 0 && c.aberto > c.limite, eBloq = (c) => c.bloqueado && c.aberto > 0;

    const aberto = soma(B), vencido = soma(venc), devedores = clientesBase.filter((c) => c.vencido > 0).sort((a, b) => b.vencido - a.vencido);
    const M = (mov || []).filter((x) => doSup(x) && doVend(x)).map((x) => ({ ...x, d: h - diaNum(String(x.dia).slice(0, 10)) }));
    const m90 = M.filter((x) => x.d >= 0 && x.d <= 90), rec90 = soma(m90, (x) => x.recebido), emit90 = soma(m90, (x) => x.emitido);
    const semMov = !!(F.cob || F.filial);     // o movimento não é separado por cobrança nem por filial
    const ind = {
      aberto, abertoQtd: B.length, abertoCli: cliDe(B),
      vencido, vencidoQtd: venc.length, vencidoCli: devedores.length, pVencido: aberto ? vencido / aberto : null,
      venc30: soma(venc.filter((x) => x.dias > 30)), venc90: soma(venc.filter((x) => x.dias > 90)),
      avencer: aberto - vencido,
      hoje: soma(B.filter((x) => x.dias === 0)), hojeQtd: B.filter((x) => x.dias === 0).length,
      sem7: soma(B.filter((x) => x.dias < 0 && x.dias >= -7)), sem7Qtd: B.filter((x) => x.dias < 0 && x.dias >= -7).length,
      novos: soma(venc.filter((x) => x.dias <= NOVOS_DIAS)), novosQtd: venc.filter((x) => x.dias <= NOVOS_DIAS).length, novosCli: cliDe(venc.filter((x) => x.dias <= NOVOS_DIAS)),
      top10: vencido ? soma(devedores.slice(0, 10), (c) => c.vencido) / vencido : null,
      ticket: devedores.length ? vencido / devedores.length : 0,
      criticos: clientesBase.filter(eCritico).length, criticosValor: soma(clientesBase.filter(eCritico), (c) => c.venc60),
      acimaLimite: clientesBase.filter(eLimite).length, bloqueados: clientesBase.filter(eBloq).length, bloqueadosValor: soma(clientesBase.filter(eBloq), (c) => c.aberto),
      antigosValor: soma(antigos), antigosQtd: antigos.length,
      temMov: !semMov && M.length > 0,
      rec7: soma(M.filter((x) => x.d >= 0 && x.d <= 7), (x) => x.recebido), rec30: soma(M.filter((x) => x.d >= 0 && x.d <= 30), (x) => x.recebido), rec90, emit90,
      pontualidade: rec90 ? 1 - soma(m90, (x) => x.rec_atraso) / rec90 : null,
      atrasoMedio: rec90 ? soma(m90, (x) => x.rec_dias_pond) / rec90 : null,
      pmr: emit90 ? aberto / emit90 * 90 : null
    };
    const aging = FAIXAS.filter(([k]) => F.antigos || k !== "fmais").map(([k, rot]) => { const l = B.filter((x) => faixaDe(x.dias) === k); return { k, rot, valor: soma(l), qtd: l.length, clientes: cliDe(l), p: aberto ? soma(l) / aberto : 0 }; });

    // ---- lista: situação, faixa e alerta escolhem os títulos; valor mínimo e busca escolhem os clientes
    const sit = { todos: () => true, vencidos: (x) => x.dias > 0, novos: (x) => x.dias > 0 && x.dias <= NOVOS_DIAS, hoje: (x) => x.dias === 0, sem7: (x) => x.dias < 0 && x.dias >= -7, avencer: (x) => x.dias <= 0 }[F.sit] || (() => true);
    const alerta = { critico: eCritico, limite: eLimite, bloq: eBloq }[F.alerta];
    let L = B.filter((x) => sit(x) && (!F.faixa || faixaDe(x.dias) === F.faixa) && (!alerta || alerta(porCli.get(x.codcli))));
    const q = semAcento(F.busca).trim();
    if (q) L = L.filter((x) => semAcento(x.cliente).includes(q) || semAcento(x.fantasia).includes(q) || semAcento(x.email).includes(q) || String(x.codcli) === q || String(x.duplic || "").includes(q));
    const grupos = new Map();
    L.forEach((x) => { let g = grupos.get(x.codcli); if (!g) { g = { ...porCli.get(x.codcli), valor: 0, qtd: 0, dias: -Infinity, prox: null, titulos: [] }; grupos.set(x.codcli, g); } g.valor += x.valor; g.qtd++; if (x.dias > g.dias) g.dias = x.dias; g.titulos.push(x); });
    let clientes = [...grupos.values()].filter((g) => g.valor >= (+F.min || 0));
    const ord = { valor: (a, b) => b.valor - a.valor, antigo: (a, b) => b.dias - a.dias || b.valor - a.valor, nome: (a, b) => String(a.nome).localeCompare(String(b.nome), "pt-BR"), qtd: (a, b) => b.qtd - a.qtd || b.valor - a.valor }[F.ordem] || ((a, b) => b.valor - a.valor);
    clientes.sort(ord);
    clientes.forEach((g) => g.titulos.sort((a, b) => b.dias - a.dias || b.valor - a.valor));
    const idsOk = new Set(clientes.map((g) => g.codcli));
    const lista = L.filter((x) => idsOk.has(x.codcli)).sort((a, b) => F.ordem === "nome" ? String(a.cliente).localeCompare(String(b.cliente), "pt-BR") || b.dias - a.dias : F.ordem === "antigo" ? b.dias - a.dias || b.valor - a.valor : b.valor - a.valor);

    // ---- por vendedor (sobre a base do escopo)
    const pv = new Map();
    B.forEach((x) => { const k = String(x.cod_vendedor ?? ""); let v = pv.get(k); if (!v) { v = { cod: x.cod_vendedor, nome: x.vendedor || (x.cod_vendedor != null ? "Vendedor " + x.cod_vendedor : "Sem vendedor"), supervisor: x.supervisor || "", aberto: 0, vencido: 0, venc30: 0, cli: new Set(), maxDias: 0 }; pv.set(k, v); }
      v.aberto += x.valor; if (x.dias > 0) { v.vencido += x.valor; v.cli.add(x.codcli); if (x.dias > 30) v.venc30 += x.valor; if (x.dias > v.maxDias) v.maxDias = x.dias; } });
    const vendedores = [...pv.values()].map((v) => ({ ...v, clientes: v.cli.size, p: v.aberto ? v.vencido / v.aberto : 0 })).sort((a, b) => b.vencido - a.vencido);

    return { ind, aging, opcoes, clientes, lista, vendedores, listaValor: soma(lista), listaQtd: lista.length };
  }

  // ---------------------------------------------------------------- tela
  async function carregar(ctx) {
    const K = ctx.S.cob;
    if (K.titulos || K.carregando || K.erro) return;
    K.carregando = true;
    try {
      const m = await ctx.sb.from("cobranca_meta").select("*").eq("id", 1).maybeSingle();
      if (m.error) throw new Error(/does not exist|schema cache|relation/i.test(m.error.message) ? "tabela" : m.error.message);
      if (!m.data || !m.data.atualizado_em) throw new Error("vazio");
      const [tit, mov] = await Promise.all([
        ctx.D.comVersao("cobranca:t", m.data.atualizado_em, () => ctx.tudo("cobranca_titulos", "codcli,cliente,fantasia,telefone,telefone2,email,cidade,bloqueado,limite,cod_vendedor,vendedor,cod_supervisor,supervisor,duplic,prest,codcob,cobranca,filial,numtransvenda,emissao,vencimento,valor")),
        ctx.D.comVersao("cobranca:m", m.data.atualizado_em, () => ctx.tudo("cobranca_movimento", "dia,cod_vendedor,cod_supervisor,emitido,recebido,rec_atraso,rec_dias_pond"))
      ]);
      K.titulos = tit; K.mov = mov; K.meta = m.data;
    } catch (e) { K.erro = String(e.message || e); }
    K.carregando = false;
    if (ctx.S.cob === K && ctx.S.rota === "cobranca") ctx.render();
  }

  function baixarCsv(nome, linhas) {
    const csv = "\ufeff" + linhas.map((l) => l.map((c) => `"${String(c == null ? "" : c).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = nome; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  // ---------------------------------------------------------------- Excel (.xlsx) com o que está no filtro
  // Quatro abas: Resumo (indicadores, régua e filtros usados), Clientes, Títulos e Vendedores.
  // A biblioteca (a mesma da Administração) só é baixada quando alguém pede o Excel.
  const LIB_XLSX = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
  let carregandoXlsx = null;
  const carregarXlsx = () => global.XLSX ? Promise.resolve(global.XLSX) : (carregandoXlsx = carregandoXlsx || new Promise((ok, falha) => {
    const e = document.createElement("script"); e.src = LIB_XLSX; e.onload = () => ok(global.XLSX);
    e.onerror = () => { carregandoXlsx = null; e.remove(); falha(new Error("Não consegui carregar o gerador de Excel.")); };
    document.head.appendChild(e);
  }));
  const r2 = (v) => Math.round((+v || 0) * 100) / 100;
  const dataXls = (iso) => { const s = String(iso || "").slice(0, 10); return /^\d{4}-\d\d-\d\d$/.test(s) ? new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10), 12) : ""; };
  // linhas = matriz (primeira linha = cabeçalho); fmt = { índice da coluna: formato do Excel }
  function aba(XLSX, linhas, larguras, fmt, comFiltro) {
    const ws = XLSX.utils.aoa_to_sheet(linhas, { cellDates: true });
    ws["!cols"] = larguras.map((w) => ({ wch: w }));
    const ref = XLSX.utils.decode_range(ws["!ref"] || "A1");
    for (const [c, z] of Object.entries(fmt || {})) for (let l = 1; l <= ref.e.r; l++) { const cel = ws[XLSX.utils.encode_cell({ r: l, c: +c })]; if (cel && (cel.t === "n" || cel.t === "d")) cel.z = z; }
    if (comFiltro && linhas.length > 1) ws["!autofilter"] = { ref: ws["!ref"] };
    return ws;
  }
  function montarExcel(XLSX, R, F, info) {
    const I = R.ind, O = R.opcoes, nome = (lista, cod) => (lista.find(([c]) => String(c) === String(cod)) || [0, cod])[1];
    const BRL = '#,##0.00', PCT = '0.0%', DT = 'dd/mm/yyyy', wb = XLSX.utils.book_new();
    const filtros = [["Supervisor", F.sup ? nome(O.sups, F.sup) : "Todos"], ["Vendedor", F.vend ? nome(O.vends, F.vend) : "Todos"], ["Cobrança", F.cob ? nome(O.cobs, F.cob) : "Todas"], ["Filial", F.filial || "Todas"],
      ["Situação", (SITUACOES.find((x) => x[0] === F.sit) || [0, ""])[1]], ["Alerta", F.alerta ? (ALERTAS.find((x) => x[0] === F.alerta) || [0, ""])[1].replace(/^\S+\s/, "") : "—"], ["Faixa de atraso", F.faixa ? FAIXAS.find((f) => f[0] === F.faixa)[1] : "Todas"],
      ["Valor mínimo por cliente", +F.min || 0], ["Busca", F.busca || "—"], ["Vencidos há mais de 1 ano", F.antigos ? "incluídos" : "fora da conta"]];
    const resumo = [["Cobrança e inadimplência", ""], ["Base do Winthor atualizada em", info.atualizado], ["Planilha gerada em", info.gerado], [],
      ["INDICADORES (do escopo: supervisor, vendedor, cobrança e filial)", ""],
      ["Em aberto (R$)", r2(I.aberto)], ["Títulos em aberto", I.abertoQtd], ["Clientes com título em aberto", I.abertoCli],
      ["Vencido (R$)", r2(I.vencido)], ["% vencido sobre o em aberto", I.pVencido == null ? "" : Math.round(I.pVencido * 1000) / 10], ["Clientes em atraso", I.vencidoCli],
      ["Vencido há mais de 30 dias (R$)", r2(I.venc30)], ["Vencido há mais de 90 dias (R$)", r2(I.venc90)],
      [`Entraram em atraso nos últimos ${NOVOS_DIAS} dias (R$)`, r2(I.novos)], ["Vencem hoje (R$)", r2(I.hoje)], ["Vencem nos próximos 7 dias (R$)", r2(I.sem7)],
      ["Recebido em 30 dias (R$)", I.temMov ? r2(I.rec30) : ""], ["Pagos em dia nos últimos 90 dias (%)", I.temMov && I.pontualidade != null ? Math.round(I.pontualidade * 1000) / 10 : ""],
      ["Atraso médio de quem pagou (dias)", I.temMov && I.atrasoMedio != null ? Math.round(I.atrasoMedio * 10) / 10 : ""], ["Prazo médio de recebimento (dias)", I.temMov && I.pmr != null ? Math.round(I.pmr * 10) / 10 : ""],
      ["10 maiores devedores sobre o vencido (%)", I.top10 == null ? "" : Math.round(I.top10 * 1000) / 10], ["Clientes bloqueados com saldo", I.bloqueados], ["Clientes acima do limite de crédito", I.acimaLimite], [],
      ["RÉGUA DE ATRASO", "Valor (R$)", "% do em aberto", "Títulos", "Clientes"], ...R.aging.map((a) => [a.rot, r2(a.valor), Math.round(a.p * 1000) / 10, a.qtd, a.clientes]), [],
      ["FILTROS DA LISTA (abas Clientes e Títulos)", ""], ...filtros, ["Total no filtro (R$)", r2(R.listaValor)], ["Títulos no filtro", R.listaQtd], ["Clientes no filtro", R.clientes.length]];
    const wsR = XLSX.utils.aoa_to_sheet(resumo); wsR["!cols"] = [{ wch: 46 }, { wch: 22 }, { wch: 16 }, { wch: 10 }, { wch: 10 }];
    resumo.forEach((l, i) => { const cel = wsR[XLSX.utils.encode_cell({ r: i, c: 1 })]; if (cel && cel.t === "n" && /R\$/.test(String(l[0]) + (i > 24 ? "R$" : ""))) cel.z = BRL; });
    XLSX.utils.book_append_sheet(wb, wsR, "Resumo");
    XLSX.utils.book_append_sheet(wb, aba(XLSX, [["Código", "Cliente", "Fantasia", "Cidade", "Telefone", "Telefone 2", "E-mail", "Vendedor", "Títulos no filtro", "Valor no filtro", "Maior atraso (dias)", "Vencido total", "Em aberto total", "Limite de crédito", "Bloqueado", "Acima do limite"],
      ...R.clientes.map((c) => [c.codcli, c.nome, c.fantasia || "", c.cidade || "", c.telefone || "", c.telefone2 || "", c.email || "", c.vendedor || "", c.qtd, r2(c.valor), Math.max(0, c.dias), r2(c.vencido), r2(c.aberto), r2(c.limite), c.bloqueado ? "sim" : "não", c.limite > 0 && c.aberto > c.limite ? "sim" : "não"])],
      [9, 40, 28, 20, 16, 16, 34, 26, 10, 15, 12, 15, 15, 15, 10, 12], { 9: BRL, 11: BRL, 12: BRL, 13: BRL }, true), "Clientes");
    XLSX.utils.book_append_sheet(wb, aba(XLSX, [["Código", "Cliente", "Fantasia", "Cidade", "Telefone", "E-mail", "Vendedor", "Supervisor", "NF / duplicata", "Parcela", "Emissão", "Vencimento", "Dias de atraso", "Faixa", "Valor", "Cobrança", "Filial", "Bloqueado"],
      ...R.lista.map((x) => [x.codcli, x.cliente || "", x.fantasia || "", x.cidade || "", x.telefone || "", x.email || "", x.vendedor || "", x.supervisor || "", /^\d{1,15}$/.test(String(x.duplic || "")) ? Number(x.duplic) : (x.duplic || ""), x.prest || "", dataXls(x.emissao), dataXls(x.vencimento), x.dias, (FAIXAS.find((f) => f[0] === faixaDe(x.dias)) || [0, ""])[1], r2(x.valor), x.cobranca || x.codcob || "", x.filial || "", x.bloqueado ? "sim" : "não"])],
      [9, 40, 28, 20, 16, 34, 26, 22, 14, 8, 12, 12, 10, 16, 15, 28, 7, 10], { 10: DT, 11: DT, 14: BRL }, true), "Títulos");
    XLSX.utils.book_append_sheet(wb, aba(XLSX, [["Vendedor", "Supervisor", "Em aberto", "Vencido", "% vencido", "Vencido há mais de 30 dias", "Clientes em atraso", "Mais antigo (dias)"],
      ...R.vendedores.map((v) => [v.nome, v.supervisor || "", r2(v.aberto), r2(v.vencido), v.aberto ? v.vencido / v.aberto : 0, r2(v.venc30), v.clientes, v.maxDias])],
      [32, 24, 15, 15, 11, 18, 12, 12], { 2: BRL, 3: BRL, 4: PCT, 5: BRL }, true), "Vendedores");
    return wb;
  }

  function tela(t, ctx) {
    const { S, P, esc, brl } = ctx;
    const K = S.cob = S.cob || { F: filtrosPadrao() };
    // O vendedor escolhido no topo da página (faixa vinho) vale aqui também, e o filtro Vendedor desta tela muda o do topo
    const selTopo = P.role !== "vendedor" ? String(S.sel || "") : "";
    if (P.role !== "vendedor" && K.selVisto !== selTopo) { K.selVisto = selTopo; Object.assign(K.F, { vend: selTopo, lim: 60, aberto: null }, selTopo ? { sup: "", visao: K.F.visao === "vendedores" ? "clientes" : K.F.visao } : {}); }
    const porVendedor = (v) => { if (ctx.definirVendedor) ctx.definirVendedor(String(v || "")); K.selVisto = P.role !== "vendedor" ? String(S.sel || "") : ""; };
    carregar(ctx);
    if (K.erro) {
      const msg = K.erro === "tabela" ? "A tela de cobrança ainda não foi criada no banco (schema_cobranca.sql)."
        : K.erro === "vazio" ? "A cobrança ainda não recebeu dados. Ela é preenchida pelo agente do Winthor (rotina COB), a cada 2 horas." : "Não foi possível carregar a cobrança: " + K.erro;
      t.innerHTML = `<div class="vazio">${esc(msg)}<br><button class="btn sm" id="cbDeNovo" style="margin-top:10px">Tentar de novo</button></div>`;
      t.querySelector("#cbDeNovo").onclick = () => { S.cob = { F: K.F }; ctx.render(); }; return;
    }
    if (!K.titulos) { t.innerHTML = `<div class="vazio">Carregando os títulos em aberto…</div>`; return; }
    const F = K.F, R = calcular(K.titulos, K.mov, F, ctx.hoje()), I = R.ind, O = R.opcoes;
    const d = (iso) => iso ? `${String(iso).slice(8, 10)}/${String(iso).slice(5, 7)}/${String(iso).slice(2, 4)}` : "";
    const pc = (v, casas = 0) => v == null ? "—" : (v * 100).toLocaleString("pt-BR", { maximumFractionDigits: casas, minimumFractionDigits: casas }) + "%";
    const n1 = (v) => v == null ? "—" : (Math.round(v * 10) / 10).toLocaleString("pt-BR");
    const int = (v) => Math.round(+v || 0).toLocaleString("pt-BR");
    const cor = (v, bom, medio) => v == null ? "" : v <= bom ? "tx-ok" : v <= medio ? "tx-warn" : "tx-bad";
    const sel = (id, rot, opcoes, atual, todos) => `<label>${rot}<select id="${id}"><option value="">${todos}</option>${opcoes.map(([c, n]) => `<option value="${esc(c)}" ${String(atual) === String(c) ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label>`;
    const diasTxt = (n) => n > 0 ? `${n} dia${n > 1 ? "s" : ""} de atraso` : n === 0 ? "vence hoje" : `vence em ${-n} dia${n < -1 ? "s" : ""}`;
    const stCls = (n) => n > 30 ? "bad" : n > 0 ? "warn" : n === 0 ? "warn" : "info";
    const quando = new Date(K.meta.atualizado_em).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    const podeNF = ctx.PERM("canhotos");
    const tile = (rot, valor, sub, cls = "", acao = "") => `<div class="tile" ${acao}><div class="l">${rot}</div><div class="v ${cls}">${valor}</div><div class="s">${sub}</div></div>`;

    const maxAging = Math.max(1, ...R.aging.map((a) => a.valor));
    const regua = `<div class="card card-pad" style="margin:12px 0">
      <div class="ap-h" style="margin:0 0 8px">Régua de atraso <span class="muted">toque numa faixa para filtrar</span></div>
      ${R.aging.map((a) => `<div data-faixa="${a.k}" style="display:grid;grid-template-columns:108px 1fr 96px 46px;gap:8px;align-items:center;padding:4px 6px;border-radius:8px;cursor:pointer;font-size:13px;${F.faixa === a.k ? "background:var(--brand-soft,#f3e8ea);font-weight:650" : ""}">
          <span>${a.rot}</span>
          <span style="background:#eef0f3;border-radius:6px;height:14px;overflow:hidden"><span style="display:block;height:100%;width:${Math.max(a.valor ? 1.5 : 0, a.valor / maxAging * 100).toFixed(1)}%;background:${COR_FAIXA[a.k]}"></span></span>
          <span style="text-align:right" title="${a.qtd} título(s) · ${a.clientes} cliente(s)">${brl(a.valor)}</span><span class="muted" style="text-align:right">${pc(a.p)}</span></div>`).join("")}
      ${!F.antigos && I.antigosQtd ? `<p class="muted" style="font-size:12px;margin:8px 2px 0">Fora da conta: ${brl(I.antigosValor)} em ${int(I.antigosQtd)} título(s) vencidos há mais de 1 ano. <a href="#" id="cbAntigos">Incluir</a></p>` : F.antigos ? `<p class="muted" style="font-size:12px;margin:8px 2px 0">Incluindo títulos vencidos há mais de 1 ano. <a href="#" id="cbAntigos">Tirar da conta</a></p>` : ""}
    </div>`;

    const atencao = [
      I.novosQtd ? [`⏰ <b>${int(I.novosQtd)}</b> título(s) de <b>${int(I.novosCli)}</b> cliente(s) entraram em atraso nos últimos ${NOVOS_DIAS} dias: <b>${brl(I.novos)}</b>`, "sit", "novos"] : null,
      I.hojeQtd ? [`📅 <b>${int(I.hojeQtd)}</b> título(s) vencem hoje: <b>${brl(I.hoje)}</b>`, "sit", "hoje"] : null,
      I.criticos ? [`🚨 <b>${int(I.criticos)}</b> cliente(s) com mais de ${brl(CRITICO_VALOR)} vencidos há mais de ${CRITICO_DIAS} dias: <b>${brl(I.criticosValor)}</b>`, "alerta", "critico"] : null,
      I.acimaLimite ? [`📈 <b>${int(I.acimaLimite)}</b> cliente(s) devendo mais que o limite de crédito`, "alerta", "limite"] : null,
      I.bloqueados ? [`🔒 <b>${int(I.bloqueados)}</b> cliente(s) bloqueado(s) com <b>${brl(I.bloqueadosValor)}</b> em aberto`, "alerta", "bloq"] : null
    ].filter(Boolean);

    const fone = (bruto, zap) => { const tel = String(bruto || "").replace(/\D/g, ""); return !tel ? "" : tel.length >= 10 ? `<a class="chip" href="tel:${tel}">📞 ${esc(bruto)}</a>${zap ? `<a class="chip" href="https://wa.me/55${tel}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ""}` : `<span class="chip" style="cursor:default">📞 ${esc(bruto)}</span>`; };
    const emails = (c) => String(c.email || "").split(/[;,\s]+/).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
    const acoes = (c) => { const em = emails(c); return `<div class="acts">
        ${fone(c.telefone, true)}${fone(c.telefone2, false)}
        ${em.length ? `<a class="chip" href="mailto:${esc(em.join(","))}?subject=${encodeURIComponent("Títulos em aberto - " + c.nome)}" title="${esc(em.join(", "))}">✉ ${esc(em[0])}${em.length > 1 ? " +" + (em.length - 1) : ""}</a><span class="chip" data-copiar="${esc(em.join("; "))}">📋 Copiar e-mail</span>` : ""}
        ${!String((c.telefone || "") + (c.telefone2 || "")).replace(/\D/g, "") && !em.length ? `<span class="muted" style="font-size:12.5px;align-self:center">sem telefone nem e-mail no cadastro</span>` : ""}
        ${P.role !== "financeiro" ? `<span class="chip" data-contato="${c.codcli}">✍ Registrar contato</span>` : ""}
        ${S.cli && S.cli.get && S.cli.get(c.codcli) ? `<span class="chip" data-loja="${c.codcli}">🏪 Ficha</span>` : ""}
        <span class="chip ${F.aberto === c.codcli ? "on" : ""}" data-abrir="${c.codcli}">${F.aberto === c.codcli ? "▾" : "▸"} ${c.qtd} título(s)</span></div>`; };
    // NF (DANFE em PDF) e canhoto da entrega, pedidos ao agente como na tela Canhotos; só para quem tem a rotina Canhotos
    K.nf = K.nf || {}; K.canh = K.canh || {};
    const dh = (s) => s ? `${String(s).slice(8, 10)}/${String(s).slice(5, 7)}/${String(s).slice(0, 4)}${String(s).length > 10 ? " " + String(s).slice(11, 16) : ""}` : "";
    const ENTREGA = { entregue: "✔ Entregue", em_rota: "🚚 Em rota", pendente: "Aguardando saída", cancelada: "✕ Carga cancelada" };
    const chaveNF = (x) => `${x.duplic}|${x.filial || ""}`;
    const botoesNF = (x) => { if (!/^\d+$/.test(String(x.duplic || ""))) return ""; const k = chaveNF(x), n = K.nf[k], c = K.canh[x.duplic];
      return `<span class="chip" data-nfpdf="${esc(k)}" data-trans="${x.numtransvenda ?? ""}" title="Abrir a nota fiscal (DANFE) em PDF">${n && n.buscando ? "⏳ Buscando…" : "🧾 NF"}</span> <span class="chip ${c && !c.buscando ? "on" : ""}" data-canh="${esc(x.duplic)}" title="Ver o canhoto assinado da entrega">${c && c.buscando ? "⏳ Buscando…" : "📄 Canhoto"}</span>`; };
    const blocoCanhoto = (x) => { const c = K.canh[x.duplic], n = K.nf[chaveNF(x)]; if (!(c && !c.buscando) && !(n && n.erro)) return "";
      const r = c && c.r, res = r && r.resultado, ents = (res && res.entregas) || [];
      const corpoC = !c || c.buscando ? "" : c.erro ? `<div class="msg err" style="margin:0">Canhoto: ${esc(c.erro)}</div>`
        : r.status === "erro" ? `<div class="msg err" style="margin:0">Não foi possível consultar o canhoto: ${esc(r.mensagem || "erro")}</div>`
        : !ents.length ? `<div class="msg info" style="margin:0">${esc(r.mensagem || "Não há entrega desta nota no Fusion.")}</div>`
        : ents.map((e) => `<div style="margin-bottom:8px"><b>${ENTREGA[e.status] || ENTREGA.pendente}${e.entregue_em ? " em " + dh(e.entregue_em) : ""}</b>
            <span class="muted">${[e.carga ? "carga " + esc(e.carga) : "", e.saida_em ? "saiu " + dh(e.saida_em) : "", e.motorista ? "motorista " + esc(e.motorista) : "", e.canhoto_em ? "canhoto enviado " + dh(e.canhoto_em) : ""].filter(Boolean).join(" · ")}</span>
            ${e.ocorrencia ? `<div style="color:var(--bad)">⚠ ${esc(e.ocorrencia)}</div>` : ""}
            ${(e.fotos || []).length ? `<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px">${e.fotos.map((f, i) => `<div><a href="${esc(f.url)}" target="_blank" rel="noopener"><img src="${esc(f.url)}" alt="Canhoto da NF ${esc(x.duplic)}" loading="lazy" style="display:block;max-width:min(100%,420px);max-height:320px;border-radius:10px;border:1px solid var(--line)"></a>
                <div class="acts"><a class="chip" href="${esc(f.url)}" target="_blank" rel="noopener">📄 Abrir canhoto${e.fotos.length > 1 ? " " + (i + 1) : ""}</a><span class="chip" data-copiar="${esc(f.url)}">🔗 Copiar link</span></div></div>`).join("")}</div>`
              : `<div class="muted" style="margin-top:4px">${e.status === "entregue" ? "Entrega sem foto de canhoto no Fusion." : "Ainda não há canhoto: a entrega não foi concluída."}</div>`}</div>`).join("");
      return `<tr><td colspan="12" style="text-align:left;white-space:normal;background:#fafbfc;padding:10px 12px">${n && n.erro ? `<div class="msg err" style="margin:0 0 8px">PDF da NF: ${esc(n.erro)}</div>` : ""}${corpoC}</td></tr>`; };
    const tabTitulos = (lista, comCliente) => `<div class="card histtab" style="margin-top:8px"><table>
        <thead><tr>${comCliente ? `<th class="fx">Cliente</th>` : ""}<th>NF / parcela</th><th>Emissão</th><th>Vencimento</th><th>Situação</th><th>Valor</th><th>Cobrança</th>${comCliente ? "<th>Vendedor</th>" : ""}${podeNF ? "<th></th>" : ""}</tr></thead>
        <tbody>${lista.map((x) => `<tr>${comCliente ? `<td class="fx"><b>${esc(x.cliente || "Cliente " + x.codcli)}</b><small>cód. ${x.codcli}${x.bloqueado ? " · bloqueado" : ""}${x.telefone ? " · " + esc(x.telefone) : ""}${x.email ? " · " + esc(x.email) : ""}</small></td>` : ""}
          <td>${esc(x.duplic || "")}${x.prest ? "-" + esc(x.prest) : ""}</td><td>${d(x.emissao)}</td><td>${d(x.vencimento)}</td>
          <td class="${x.dias > 30 ? "tx-bad" : x.dias > 0 ? "tx-warn" : ""}">${diasTxt(x.dias)}</td><td style="text-align:right"><b>${brl(x.valor)}</b></td><td>${esc(x.cobranca || x.codcob || "")}</td>
          ${comCliente ? `<td>${esc(x.vendedor || "")}</td>` : ""}${podeNF ? `<td style="text-align:left">${botoesNF(x)}</td>` : ""}</tr>${podeNF ? blocoCanhoto(x) : ""}`).join("")}</tbody></table></div>`;

    const visClientes = () => R.clientes.slice(0, F.lim).map((c) => `<div class="it"><div class="st ${stCls(c.dias)}" title="${diasTxt(c.dias)}">${c.dias > 0 ? c.dias : c.dias === 0 ? "hoje" : "•"}</div><div class="bd">
        <div class="t">${esc(c.nome)} <span style="font-weight:750;white-space:nowrap">· ${brl(c.valor)}</span>${c.bloqueado ? ` <span class="badge bad">bloqueado</span>` : ""}${c.limite > 0 && c.aberto > c.limite ? ` <span class="badge warn">acima do limite</span>` : ""}</div>
        <div class="d">cód. ${c.codcli}${c.fantasia && c.fantasia !== c.nome ? " · " + esc(c.fantasia) : ""}${c.cidade ? " · " + esc(c.cidade) : ""}${c.vendedor && P.role !== "vendedor" ? " · " + esc(c.vendedor) : ""}</div>
        <div class="d">${c.dias > 0 ? `mais antigo há <b>${c.dias} dias</b> · ` : ""}vencido ${brl(c.vencido)} · em aberto ${brl(c.aberto)}${c.limite > 0 ? ` · limite ${brl(c.limite)}` : ""}</div>
        ${acoes(c)}${F.aberto === c.codcli ? tabTitulos(c.titulos, false) : ""}</div></div>`).join("");
    const visVendedores = () => `<div class="card histtab"><table><thead><tr><th class="fx">Vendedor</th><th>Em aberto</th><th>Vencido</th><th>% vencido</th><th>Vencido +30 dias</th><th>Clientes em atraso</th><th>Mais antigo</th></tr></thead>
        <tbody>${R.vendedores.map((v) => `<tr data-vend="${v.cod ?? ""}" style="cursor:pointer"><td class="fx"><b>${esc(v.nome)}</b>${v.supervisor ? `<small>${esc(v.supervisor)}</small>` : ""}</td><td>${brl(v.aberto)}</td><td><b>${brl(v.vencido)}</b></td>
          <td class="${cor(v.p, 0.05, 0.15)}">${pc(v.p, 1)}</td><td>${brl(v.venc30)}</td><td>${v.clientes}</td><td>${v.maxDias ? v.maxDias + " dias" : "—"}</td></tr>`).join("")}</tbody></table></div>`;

    const corpo = F.visao === "vendedores" ? visVendedores()
      : !R.clientes.length ? `<div class="vazio">Nenhum título neste filtro.</div>`
      : F.visao === "titulos" ? tabTitulos(R.lista.slice(0, F.lim * 5), true) : `<div class="lst">${visClientes()}</div>`;
    const total = F.visao === "titulos" ? R.lista.length : R.clientes.length, mostrados = F.visao === "titulos" ? F.lim * 5 : F.lim;

    t.innerHTML = `
      <div class="histf">
        ${P.role === "admin" || ctx.PERM("cobranca") ? (O.sups.length > 1 ? sel("cbSup", "Supervisor", O.sups, F.sup, "Todos") : "") : ""}
        ${P.role !== "vendedor" && O.vends.length > 1 ? sel("cbVend", "Vendedor", O.vends, F.vend, "Todos") : ""}
        ${O.cobs.length > 1 ? sel("cbCob", "Cobrança", O.cobs, F.cob, "Todas") : ""}
        ${O.filiais.length > 1 ? sel("cbFil", "Filial", O.filiais, F.filial, "Todas") : ""}
        <label>Valor mínimo por cliente<select id="cbMin">${MINIMOS.map((v) => `<option value="${v}" ${+F.min === v ? "selected" : ""}>${v ? "a partir de " + brl(v) : "Qualquer valor"}</option>`).join("")}</select></label>
        <label class="g">Buscar<input type="search" id="cbBusca" placeholder="Cliente, código, e-mail ou número da nota" value="${esc(F.busca)}" style="border:1px solid var(--line);border-radius:9px;padding:7px 10px;font:inherit"></label>
      </div>
      <div class="tiles">
        ${tile("💰 Em aberto", brl(I.aberto), `${int(I.abertoQtd)} título(s) · ${int(I.abertoCli)} cliente(s)`, "", `data-sit="todos"`)}
        ${tile("⚠ Vencido", brl(I.vencido), `<b class="${cor(I.pVencido, 0.05, 0.15)}">${pc(I.pVencido, 1)}</b> do que está em aberto · ${int(I.vencidoCli)} cliente(s)`, "tx-bad", `data-sit="vencidos"`)}
        ${tile("Vencido há mais de 30 dias", brl(I.venc30), `${pc(I.aberto ? I.venc30 / I.aberto : null, 1)} do em aberto · mais de 90 dias: ${brl(I.venc90)}`)}
        ${tile("⏰ Entraram em atraso", brl(I.novos), `${int(I.novosQtd)} título(s) nos últimos ${NOVOS_DIAS} dias`, I.novosQtd ? "tx-warn" : "", `data-sit="novos"`)}
        ${tile("📅 Vencem hoje", brl(I.hoje), `${int(I.hojeQtd)} título(s) · próximos 7 dias: ${brl(I.sem7)}`, "", `data-sit="hoje"`)}
        ${tile("Recebido em 30 dias", I.temMov ? brl(I.rec30) : "—", I.temMov ? `últimos 7 dias: ${brl(I.rec7)}` : "não disponível com filtro de cobrança ou filial")}
        ${tile("Pagos em dia (90 dias)", I.temMov ? pc(I.pontualidade) : "—", I.temMov ? `atraso médio de quem pagou: ${n1(I.atrasoMedio)} dia(s)` : "", I.temMov ? cor(1 - (I.pontualidade ?? 1), 0.15, 0.3) : "")}
        ${tile("Prazo médio de recebimento", I.temMov && I.pmr != null ? n1(I.pmr) + " <small>dias</small>" : "—", I.temMov ? `em aberto ÷ emitido em 90 dias · 10 maiores devedores: ${pc(I.top10)} do vencido` : "")}
      </div>
      ${atencao.length ? `<div class="msg" style="margin:12px 0 0;background:var(--warn-soft,#fdf3d7);color:#5b4300"><b>Atenção hoje</b>${atencao.map(([txt, tipo, v]) => `<div data-at="${tipo}:${v}" style="cursor:pointer;margin-top:5px">${txt} <span style="text-decoration:underline">ver</span></div>`).join("")}</div>` : ""}
      ${regua}
      <div class="chips wrap">${SITUACOES.map(([v, l]) => `<span class="chip ${F.sit === v && !F.alerta ? "on" : ""}" data-sit="${v}">${l}</span>`).join("")}</div>
      <div class="chips wrap">${ALERTAS.map(([v, l]) => `<span class="chip ${F.alerta === v ? "on" : ""}" data-alerta="${v}">${l}</span>`).join("")}${F.faixa ? `<span class="chip on" data-faixa="${F.faixa}">✕ ${FAIXAS.find((f) => f[0] === F.faixa)[1]}</span>` : ""}</div>
      <div class="chips wrap"><span class="muted" style="font-size:12.5px;align-self:center">Ver por:</span>${[["clientes", "Clientes"], ["titulos", "Títulos"], ...(P.role !== "vendedor" ? [["vendedores", "Vendedores"]] : [])].map(([v, l]) => `<span class="chip ${F.visao === v ? "on" : ""}" data-visao="${v}">${l}</span>`).join("")}
        ${F.visao !== "vendedores" ? `<span class="muted" style="font-size:12.5px;align-self:center;margin-left:8px">Ordenar:</span>${ORDENS.filter(([v]) => F.visao === "clientes" || v !== "qtd").map(([v, l]) => `<span class="chip ${F.ordem === v ? "on" : ""}" data-ordem="${v}">${l}</span>`).join("")}` : ""}
        <span class="chip" id="cbXls" style="margin-left:auto;border-color:var(--brand);color:var(--brand);font-weight:650" title="Excel com 4 abas: resumo, clientes, títulos e vendedores, do que está no filtro">⬇ Baixar Excel</span><span class="chip" id="cbCsv" title="Arquivo simples (.csv) só com os títulos do filtro">CSV</span></div>
      ${F.visao !== "vendedores" ? `<p class="muted" style="font-size:12.5px;margin:2px 2px 8px">No filtro: <b>${brl(R.listaValor)}</b> em ${int(R.listaQtd)} título(s) de ${int(R.clientes.length)} cliente(s).</p>` : ""}
      ${corpo}
      ${F.visao !== "vendedores" && total > mostrados ? `<div style="text-align:center;margin:10px 0"><button class="btn sm" id="cbMais">Mostrar mais (${int(total - mostrados)} restantes)</button></div>` : ""}
      <p class="muted" style="font-size:12px;margin:12px 2px">Base: contas a receber do Winthor, atualizada em ${quando} (a cada 2 horas). Vendedor = o da carteira do cliente. <b>% vencido</b> = vencido ÷ tudo que está em aberto; verde até 5%, amarelo até 15%. <b>Pagos em dia</b> e <b>atraso médio</b> olham o que foi recebido nos últimos 90 dias. <b>Prazo médio de recebimento</b> = em aberto ÷ emitido em 90 dias × 90. Ficam de fora desdobramentos, devoluções, bonificações, créditos, cancelados e perdas${F.antigos ? "" : ", e os títulos vencidos há mais de 1 ano"}.</p>`;

    // ---- cliques
    const mudar = (campos) => { Object.assign(F, { lim: 60, aberto: null }, campos); ctx.render(); };
    const q = (s) => t.querySelector(s), todos = (s, f) => t.querySelectorAll(s).forEach(f);
    [["#cbSup", (v) => { porVendedor(""); mudar({ sup: v, vend: "" }); }], ["#cbVend", (v) => { porVendedor(v); mudar({ vend: v }); }], ["#cbCob", (v) => mudar({ cob: v })], ["#cbFil", (v) => mudar({ filial: v })], ["#cbMin", (v) => mudar({ min: +v })]]
      .forEach(([s, f]) => { const e = q(s); if (e) e.onchange = () => f(e.value); });
    const b = q("#cbBusca"); let espera = null;
    b.oninput = () => { clearTimeout(espera); espera = setTimeout(() => { const pos = b.selectionStart; F.busca = b.value; F.lim = 60; ctx.render(); const n = t.querySelector("#cbBusca"); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (_) {} } }, 350); };
    todos("[data-sit]", (x) => x.onclick = () => mudar({ sit: x.dataset.sit, alerta: "", faixa: "", visao: F.visao === "vendedores" ? "clientes" : F.visao }));
    todos("[data-alerta]", (x) => x.onclick = () => mudar({ alerta: F.alerta === x.dataset.alerta ? "" : x.dataset.alerta, sit: "todos", faixa: "", visao: "clientes" }));
    todos("[data-at]", (x) => x.onclick = () => { const [tipo, v] = x.dataset.at.split(":"); mudar(tipo === "sit" ? { sit: v, alerta: "", faixa: "", visao: "clientes" } : { alerta: v, sit: "todos", faixa: "", visao: "clientes" }); });
    todos("[data-faixa]", (x) => x.onclick = () => mudar({ faixa: F.faixa === x.dataset.faixa ? "" : x.dataset.faixa, sit: "todos", alerta: "", visao: F.visao === "vendedores" ? "clientes" : F.visao }));
    todos("[data-visao]", (x) => x.onclick = () => mudar({ visao: x.dataset.visao }));
    todos("[data-ordem]", (x) => x.onclick = () => mudar({ ordem: x.dataset.ordem }));
    todos("[data-abrir]", (x) => x.onclick = () => { const c = Number(x.dataset.abrir); F.aberto = F.aberto === c ? null : c; ctx.render(); });
    todos("[data-contato]", (x) => x.onclick = () => ctx.abrirContato(Number(x.dataset.contato)));
    todos("[data-loja]", (x) => x.onclick = () => ctx.abrirLoja(Number(x.dataset.loja)));
    todos("[data-copiar]", (x) => x.onclick = async () => { try { await navigator.clipboard.writeText(x.dataset.copiar); x.textContent = "✔ Copiado"; } catch (_) { x.textContent = x.dataset.copiar; } });
    const vivo = () => S.cob === K && S.rota === "cobranca";
    todos("[data-nfpdf]", (x) => x.onclick = () => {
      const k = x.dataset.nfpdf; if (K.nf[k] && K.nf[k].buscando) return;
      const [nota, filial] = k.split("|");
      const p = ctx.danfe({ numnota: Number(nota), filial: filial || null, numtransvenda: Number(x.dataset.trans) || null });   // abre a aba já no clique
      K.nf[k] = { buscando: true }; ctx.render();
      p.then(() => { K.nf[k] = null; }, (e) => { K.nf[k] = { erro: String(e.message || e) }; }).then(() => { if (vivo()) ctx.render(); });
    });
    todos("[data-canh]", (x) => x.onclick = () => {
      const nota = x.dataset.canh, c = K.canh[nota]; if (c && c.buscando) return;
      if (c) { delete K.canh[nota]; return ctx.render(); }           // segundo toque fecha
      K.canh[nota] = { buscando: true }; ctx.render();
      ctx.canhoto(nota).then((r) => { K.canh[nota] = { r }; }, (e) => { K.canh[nota] = { erro: String(e.message || e) }; }).then(() => { if (vivo()) ctx.render(); });
    });
    todos("tr[data-vend]", (x) => x.onclick = () => { porVendedor(x.dataset.vend); mudar({ vend: x.dataset.vend, visao: "clientes" }); });
    const a = q("#cbAntigos"); if (a) a.onclick = (e) => { e.preventDefault(); mudar({ antigos: !F.antigos, faixa: "" }); };
    const m = q("#cbMais"); if (m) m.onclick = () => { F.lim += 60; ctx.render(); };
    q("#cbXls").onclick = async () => {
      const bt = q("#cbXls"); if (K.gerandoXls) return; K.gerandoXls = true; bt.textContent = "Preparando o Excel…";
      try {
        const XLSX = await carregarXlsx();
        const wb = montarExcel(XLSX, R, F, { atualizado: quando, gerado: new Date().toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) });
        const bytes = XLSX.write(wb, { bookType: "xlsx", type: "array", compression: true });
        const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
        a.download = `Cobranca ${ctx.hoje()}${F.vend ? " - " + String((O.vends.find(([c]) => String(c) === String(F.vend)) || [0, "vendedor " + F.vend])[1]).replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 40) : ""}.xlsx`;
        document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
        if (bt.isConnected) bt.textContent = "✔ Excel baixado";
      } catch (e) { if (bt.isConnected) bt.textContent = "Não consegui gerar o Excel — use o CSV"; }
      K.gerandoXls = false;
    };
    q("#cbCsv").onclick = () => {
      if (F.visao === "vendedores") return baixarCsv(`Cobranca por vendedor ${ctx.hoje()}.csv`, [["Vendedor", "Supervisor", "Em aberto", "Vencido", "% vencido", "Vencido +30 dias", "Clientes em atraso", "Mais antigo (dias)"],
        ...R.vendedores.map((v) => [v.nome, v.supervisor, nCsv(v.aberto), nCsv(v.vencido), nCsv(v.p * 100), nCsv(v.venc30), v.clientes, v.maxDias])]);
      baixarCsv(`Cobranca titulos ${ctx.hoje()}.csv`, [["Código", "Cliente", "Fantasia", "Telefone", "Telefone 2", "E-mail", "Cidade", "Vendedor", "Supervisor", "NF", "Parcela", "Emissão", "Vencimento", "Dias de atraso", "Valor", "Cobrança", "Filial", "Bloqueado", "Limite de crédito"],
        ...R.lista.map((x) => [x.codcli, x.cliente, x.fantasia, x.telefone, x.telefone2, x.email, x.cidade, x.vendedor, x.supervisor, x.duplic, x.prest, d(x.emissao), d(x.vencimento), x.dias, nCsv(x.valor), x.cobranca || x.codcob, x.filial, x.bloqueado ? "sim" : "não", nCsv(x.limite)])]);
    };
  }
  const nCsv = (v) => String(Math.round((+v || 0) * 100) / 100).replace(".", ",");

  const api = { tela, calcular, faixaDe, filtrosPadrao, montarExcel };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.MixCobranca = api;
})(typeof window !== "undefined" ? window : globalThis);
