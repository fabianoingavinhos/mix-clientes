/* =====================================================================
   Relatório "Vendas <mês>/<ano>" em PDF, por vendedor — mesmo modelo do relatório
   entregue aos supervisores (cabeçalho azul, 4 blocos, clientes em queda, em
   crescimento e os que ainda não compraram).
   Usado pela tela "Comparativo do mês" (app.js). Só desenha: recebe as linhas da
   tabela comparativo_mes já filtradas para um vendedor.
   Depende do jsPDF (carregado sob demanda pelo app); roda também no Node para teste.
   ===================================================================== */
(function (global) {
  const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  const MESES_LONGOS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const r2 = (v) => Math.round((+v || 0) * 100) / 100;
  const LIM_VARIACAO = 40, LIM_ABERTO = 30;   // mesmos cortes do relatório de referência

  // As fontes padrão do PDF só têm Latin-1: troca os sinais que ficariam ilegíveis
  const T = (s) => String(s == null ? "" : s).replace(/[−–—]/g, "-").replace(/…/g, "...").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x09\x0a\x20-\xff]/g, "");
  const milhar = (n) => String(Math.abs(Math.round(+n || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const brl = (v) => (Math.round(+v || 0) < 0 ? "-" : "") + "R$ " + milhar(v);
  const brlSinal = (v) => { const n = Math.round(+v || 0); return (n > 0 ? "+" : n < 0 ? "-" : "") + "R$ " + milhar(n); };
  const pctTxt = (x) => x == null ? "-" : (x > 0 ? "+" : x < 0 ? "-" : "") + Math.abs(Math.round(x * 100)) + "%";

  function classe(r) {
    const v = r2((+r.liq_atual || 0) - (+r.liq_ant_parcial || 0));
    if (v < 0) return "queda";
    if (v > 0) return "cresc";
    return (+r.compras_atual || 0) === 0 && (+r.compras_ant || 0) > 0 ? "aberto" : "estavel";
  }
  const variacao = (r) => r2((+r.liq_atual || 0) - (+r.liq_ant_parcial || 0));

  // Números do relatório de um vendedor (os mesmos da tela)
  function resumir(rows) {
    const s = { atual: 0, antParcial: 0, antFechado: 0, clientes: rows.length, compraram: 0, abertoValor: 0, queda: [], cresc: [], aberto: [] };
    rows.forEach((r) => {
      s.atual += +r.liq_atual || 0; s.antParcial += +r.liq_ant_parcial || 0; s.antFechado += +r.liq_ant_fechado || 0;
      if ((+r.compras_atual || 0) > 0) s.compraram++;
      const c = classe(r);
      if (c === "aberto") { s.aberto.push(r); s.abertoValor += +r.liq_ant_fechado || 0; } else if (c === "queda") s.queda.push(r); else if (c === "cresc") s.cresc.push(r);
    });
    s.queda.sort((a, b) => variacao(a) - variacao(b));
    s.cresc.sort((a, b) => variacao(b) - variacao(a));
    s.aberto.sort((a, b) => (+b.liq_ant_fechado || 0) - (+a.liq_ant_fechado || 0));
    s.variacao = r2(s.atual - s.antParcial);
    s.pct = s.antParcial > 0 ? s.variacao / s.antParcial : null;
    s.somaQueda = s.queda.reduce((a, r) => a + variacao(r), 0);
    s.somaCresc = s.cresc.reduce((a, r) => a + variacao(r), 0);
    return s;
  }

  function periodo(mesAtual) {
    const [ay, am] = String(mesAtual || "").slice(0, 10).split("-").map(Number);
    const m = (am || 1) - 1;
    return { ano: ay, anoAnt: ay - 1, mes: MESES[m], mesLongo: MESES_LONGOS[m], mesA: `${MESES[m]}/${ay}`, mesB: `${MESES[m]}/${ay - 1}` };
  }
  const nomeArquivo = (vendedor, mesAtual) => { const p = periodo(mesAtual); return `Vendas ${cap(p.mes)} ${p.ano} - ${String(vendedor || "Vendedor").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim()}.pdf`; };

  const COR = { azul: [14, 61, 126], tinta: [28, 32, 40], cinza: [102, 110, 122], linha: [222, 226, 232], bloco: [245, 247, 250],
    verde: [0, 108, 16], verdeF: [232, 246, 234], vermelho: [176, 28, 28], vermelhoF: [252, 235, 235], ambar: [138, 90, 0], ambarF: [255, 245, 220], barra: [37, 125, 224], barraF: [230, 230, 230] };
  const X0 = 42.5, X1 = 553, LARG = X1 - X0, Y_FIM = 772;

  // dados: { vendedor, cod, supervisor, rows, mesAtual: "AAAA-MM-01", geradoEm: Date }
  function montar(JsPDF, dados) {
    const doc = new JsPDF({ unit: "pt", format: "a4", compress: true });
    const p = periodo(dados.mesAtual), s = resumir(dados.rows || []);
    const MesA = cap(p.mesA), MesB = cap(p.mesB);
    const g = dados.geradoEm || new Date();
    const gerado = `${String(g.getDate()).padStart(2, "0")}/${String(g.getMonth() + 1).padStart(2, "0")}/${g.getFullYear()}`;
    const nome = T(dados.vendedor || "Vendedor");
    doc.setProperties({ title: nome, subject: `Vendas ${cap(p.mesLongo)}/${p.ano}`, creator: "Mix Clientes" });
    const fonte = (negrito, tam, cor) => { doc.setFont("helvetica", negrito ? "bold" : "normal"); doc.setFontSize(tam); doc.setTextColor(...(cor || COR.tinta)); };
    const txt = (t, x, y, o) => doc.text(T(t), x, y, o || {});
    const caixa = (x, y, w, h, cor) => { doc.setFillColor(...cor); doc.rect(x, y, w, h, "F"); };
    // sinais desenhados (as fontes padrão não têm triângulo nem círculo)
    const tri = (x, y, cima, cor, t = 2.6) => { doc.setFillColor(...cor); if (cima) doc.triangle(x - t, y + t * 0.75, x + t, y + t * 0.75, x, y - t * 0.9, "F"); else doc.triangle(x - t, y - t * 0.8, x + t, y - t * 0.8, x, y + t * 0.85, "F"); };
    const bola = (x, y, cor, raio = 2.4) => { doc.setFillColor(...cor); doc.circle(x, y, raio, "F"); };
    const corta = (t, larg) => { t = T(t); if (doc.getTextWidth(t) <= larg) return t; while (t.length > 1 && doc.getTextWidth(t + "...") > larg) t = t.slice(0, -1); return t.trimEnd() + "..."; };
    // nome do cliente em até 2 linhas, com "..." se passar
    const duasLinhas = (t, larg) => { const ls = doc.splitTextToSize(T(t), larg); if (ls.length <= 2) return ls; return [ls[0], corta(ls.slice(1).join(" "), larg)]; };

    let pagina = 0, y = 0;
    function novaPagina() {
      if (pagina) doc.addPage();
      pagina++;
      caixa(0, 0, 595.28, 62.5, COR.azul);
      fonte(true, 13.5, [255, 255, 255]); txt(corta(nome, 330), X0, 30);
      fonte(false, 7.6, [255, 255, 255]); txt(`Vendedor · RCA ${dados.cod ?? ""} · Supervisor: ${dados.supervisor || "-"}`, X0, 46.5);
      txt(`Vendas · ${cap(p.mesLongo)}/${p.ano}`, X1, 30, { align: "right" });
      txt(`Parcial do mês · gerado em ${gerado}`, X1, 46.5, { align: "right" });
      fonte(false, 6.6, COR.cinza);
      txt(`Venda líquida (faturado menos devoluções). Comparação: ${p.mesA} até agora x ${p.mesB} até o mesmo dia.`, X0, 812);
      txt(`Página ${pagina}`, X1, 812, { align: "right" });
      y = 79.5;
    }
    novaPagina();

    // ---- 4 blocos
    const lb = (LARG - 9) / 4, hb = 59;
    const blocos = [
      { fundo: COR.bloco, rot: `${MesA} até agora`, val: brl(s.atual), sub: `${s.compraram} de ${s.clientes} clientes já compraram` },
      { fundo: COR.bloco, rot: `${MesB} até o mesmo dia`, val: brl(s.antParcial), sub: `${MesB} mês fechado: ${brl(s.antFechado)}` },
      { fundo: s.variacao < 0 ? COR.vermelhoF : s.variacao > 0 ? COR.verdeF : COR.bloco, rot: "Resultado: ", rotB: s.variacao > 0 ? "Crescimento" : s.variacao < 0 ? "Queda" : "Sem variação",
        val: s.variacao === 0 ? "R$ 0" : brlSinal(s.variacao), cor: s.variacao < 0 ? COR.vermelho : s.variacao > 0 ? COR.verde : COR.tinta, sinal: s.variacao,
        sub: s.pct == null ? `sem venda no mesmo período de ${p.anoAnt}` : `${pctTxt(s.pct)} sobre o mesmo período de ${p.anoAnt}` },
      { fundo: COR.ambarF, rot: "Ainda não compraram", val: `${s.aberto.length} cliente${s.aberto.length === 1 ? "" : "s"}`, sub: `Compraram ${brl(s.abertoValor)} em ${p.mesB}` }
    ];
    blocos.forEach((b, i) => {
      const x = X0 + i * (lb + 3);
      caixa(x, y, lb, hb, b.fundo);
      fonte(false, 6.8, COR.cinza); txt(b.rot, x + 7, y + 12.5);
      if (b.rotB) { const w = doc.getTextWidth(T(b.rot)); fonte(true, 6.8, COR.tinta); txt(b.rotB, x + 7 + w, y + 12.5); }
      fonte(true, 14.5, b.cor || COR.tinta);
      let xv = x + 7;
      if (b.sinal) { tri(xv + 3, y + 23.5, b.sinal > 0, b.cor, 3); xv += 10; }
      txt(b.val, xv, y + 28);
      fonte(false, 6.6, COR.cinza);
      doc.splitTextToSize(T(b.sub), lb - 14).slice(0, 2).forEach((l, k) => txt(l, x + 7, y + 39 + k * 8));
    });
    y += hb + 10;

    // ---- quanto do mês fechado do ano anterior já foi vendido
    const frac = s.antFechado > 0 ? s.atual / s.antFechado : 0;
    fonte(false, 7, COR.cinza);
    const t1 = `Já vendido em ${p.mesA} equivale a `, t2 = `${Math.round(frac * 100)}%`, t3 = ` de todo o ${p.mesLongo}/${p.anoAnt}`;
    txt(t1, X0, y + 5); let xw = X0 + doc.getTextWidth(T(t1));
    fonte(true, 7, COR.tinta); txt(t2, xw, y + 5); xw += doc.getTextWidth(t2);
    fonte(false, 7, COR.cinza); txt(t3, xw, y + 5);
    const bx = 342, bw = X1 - bx - 10;
    doc.setFillColor(...COR.barraF); doc.roundedRect(bx, y + 0.5, bw, 5, 2.5, 2.5, "F");
    if (frac > 0) { doc.setFillColor(...COR.barra); doc.roundedRect(bx, y + 0.5, Math.max(5, bw * Math.min(1, frac)), 5, 2.5, 2.5, "F"); }
    y += 16;

    // ---- como ler
    fonte(false, 6.6, COR.cinza);
    const ler = `Como ler: a comparação é da parcial de ${p.mesLongo}/${p.ano} contra o mesmo período de ${p.mesLongo}/${p.anoAnt}. Crescimento = cliente comprou mais que no mesmo período de ${p.anoAnt}. Queda = comprou menos, ou já tinha comprado até esta data em ${p.anoAnt} e ainda não comprou. Ainda não comprou = comprou em ${p.mesB} mais adiante no mês; é a oportunidade em aberto.`;
    const linhasLer = doc.splitTextToSize(T(ler), LARG - 14);
    const hLer = linhasLer.length * 8.2 + 9;
    doc.setDrawColor(...COR.linha); doc.setLineWidth(0.6); doc.rect(X0, y, LARG, hLer, "S");
    linhasLer.forEach((l, k) => txt(l, X0 + 7, y + 10.5 + k * 8.2));
    y += hLer + 12;

    // ---- seções
    const COLS_VAR = [
      { t: "Cliente", x: X0 + 4, larg: 138 }, { t: "Telefone", x: 194, larg: 72 },
      { t: [`${MesB} até`, "o mesmo dia"], x: 313, dir: true }, { t: [MesA, "até agora"], x: 368, dir: true },
      { t: "Variação R$", x: 434, dir: true }, { t: "Var. %", x: 481, dir: true }, { t: [MesB, "mês fechado"], x: X1 - 4, dir: true }
    ];
    const COLS_ABERTO = [{ t: "Cliente", x: X0 + 4, larg: 296 }, { t: "Telefone", x: 348, larg: 110 }, { t: [`Comprou em ${p.mesB}`, "(mês fechado)"], x: X1 - 4, dir: true }];
    function cabecalhoTabela(cols) {
      caixa(X0, y, LARG, 21, COR.azul);
      fonte(true, 6.6, [255, 255, 255]);
      cols.forEach((c) => { const ls = [].concat(c.t); ls.forEach((l, k) => txt(l, c.x, y + (ls.length > 1 ? 9 : 13) + k * 7.6, c.dir ? { align: "right" } : {})); });
      y += 21;
    }
    function secao(titulo, resumo, cor, fundo, sinal, cols, lista, limite, linha, rodape) {
      if (!lista.length) return;
      if (y + 21 + 21 + 30 > Y_FIM) novaPagina();
      caixa(X0, y, LARG, 17, fundo);
      if (sinal === "bola") bola(X0 + 9, y + 8.5, cor); else tri(X0 + 9, y + 8.5, sinal === "cima", cor);
      fonte(true, 9.4, cor); txt(titulo, X0 + 15, y + 12);
      fonte(false, 6.8, COR.tinta); txt(resumo, X1 - 5, y + 11.5, { align: "right" });
      y += 21;
      cabecalhoTabela(cols);
      lista.slice(0, limite).forEach((r) => {
        fonte(false, 6.9, COR.tinta);
        const nomeLs = duasLinhas(r.cliente || "Cliente " + r.codcli, cols[0].larg);
        const h = nomeLs.length > 1 ? 21.5 : 14.6;
        if (y + h > Y_FIM) { novaPagina(); cabecalhoTabela(cols); fonte(false, 6.9, COR.tinta); }
        const base = y + h / 2 + 2.4;
        nomeLs.forEach((l, k) => txt(l, cols[0].x, nomeLs.length > 1 ? y + 9 + k * 7.8 : base));
        txt(corta(r.telefone || "", cols[1].larg), cols[1].x, base);
        linha(r, base);
        doc.setDrawColor(...COR.linha); doc.setLineWidth(0.5); doc.line(X0, y + h, X1, y + h);
        y += h;
      });
      if (lista.length > limite) { fonte(false, 6.6, COR.cinza); if (y + 12 > Y_FIM) novaPagina(); txt(rodape(lista.slice(limite)), X0, y + 8.5); y += 12; }
      y += 12;
    }
    const linhaVar = (r, base) => {
      const v = variacao(r), cor = v < 0 ? COR.vermelho : COR.verde;
      fonte(false, 6.9, COR.tinta);
      txt(brl(r.liq_ant_parcial), COLS_VAR[2].x, base, { align: "right" });
      txt(brl(r.liq_atual), COLS_VAR[3].x, base, { align: "right" });
      txt(brl(r.liq_ant_fechado), COLS_VAR[6].x, base, { align: "right" });
      fonte(false, 6.9, cor);
      const tv = brlSinal(v); txt(tv, COLS_VAR[4].x, base, { align: "right" });
      tri(COLS_VAR[4].x - doc.getTextWidth(tv) - 4.5, base - 2.3, v > 0, cor, 2.2);
      const pc = +r.liq_ant_parcial > 0 ? v / +r.liq_ant_parcial : null;
      fonte(false, 6.9, pc == null ? COR.cinza : cor); txt(pctTxt(pc), COLS_VAR[5].x, base, { align: "right" });
    };
    secao("Clientes em queda", `${s.queda.length} cliente(s) · ${brlSinal(s.somaQueda)}`, COR.vermelho, COR.vermelhoF, "baixo", COLS_VAR, s.queda, LIM_VARIACAO, linhaVar,
      (resto) => `... e mais ${resto.length} clientes, somando ${brlSinal(resto.reduce((a, r) => a + variacao(r), 0))} de variação.`);
    secao("Clientes em crescimento", `${s.cresc.length} cliente(s) · ${brlSinal(s.somaCresc)}`, COR.verde, COR.verdeF, "cima", COLS_VAR, s.cresc, LIM_VARIACAO, linhaVar,
      (resto) => `... e mais ${resto.length} clientes, somando ${brlSinal(resto.reduce((a, r) => a + variacao(r), 0))} de variação.`);
    secao(`Ainda não compraram em ${p.mesA} - oportunidade`, `${s.aberto.length} cliente(s) · ${brl(s.abertoValor)} em ${p.mesB}`, COR.ambar, COR.ambarF, "bola", COLS_ABERTO, s.aberto, LIM_ABERTO,
      (r, base) => { fonte(false, 6.9, COR.tinta); txt(brl(r.liq_ant_fechado), COLS_ABERTO[2].x, base, { align: "right" }); },
      (resto) => `... e mais ${resto.length} clientes que ainda não compraram, que somaram ${brl(resto.reduce((a, r) => a + (+r.liq_ant_fechado || 0), 0))} em ${p.mesB} (lista completa na tela Comparativo do mês).`);
    if (!s.queda.length && !s.cresc.length && !s.aberto.length) { fonte(false, 8, COR.cinza); txt("Sem movimento para comparar neste mês.", X0, y + 10); }
    return doc;
  }

  const api = { montar, resumir, nomeArquivo, periodo, LIM_VARIACAO, LIM_ABERTO };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else global.MixRelComp = api;
})(typeof window !== "undefined" ? window : globalThis);
