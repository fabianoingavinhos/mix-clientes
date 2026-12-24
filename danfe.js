/* =====================================================================
   DANFE (Documento Auxiliar da Nota Fiscal Eletrônica) em PDF, desenhado a partir
   do XML autorizado da NF-e que o agente traz do Winthor.
   Usado pela tela "Canhotos de entrega" (app.js), botão "Imprimir NF (PDF)".
   Só lê o XML e desenha: nada é calculado aqui, todos os valores vêm da nota.
   Depende do jsPDF (carregado sob demanda pelo app); roda também no Node para teste.
   ===================================================================== */
(function (global) {
  // ---------------------------------------------------------------- leitura do XML (sem DOM: funciona igual no Node)
  const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  const dec = (s) => String(s == null ? "" : s).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, c) =>
    c[0] === "#" ? String.fromCharCode(/^#x/i.test(c) ? parseInt(c.slice(2), 16) : parseInt(c.slice(1), 10)) : (ENT[c.toLowerCase()] ?? m));
  const reTag = (tag) => new RegExp(`<(?:[A-Za-z0-9]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9]+:)?${tag}>`);
  const bloco = (xml, tag) => { const m = reTag(tag).exec(xml || ""); return m ? m[1] : ""; };
  const blocos = (xml, tag) => { const re = new RegExp(reTag(tag).source, "g"), r = []; let m; while ((m = re.exec(xml || ""))) r.push(m[0]); return r; };
  const val = (xml, tag) => dec(bloco(xml, tag)).trim();

  const soNum = (s) => String(s || "").replace(/\D/g, "");
  const docFmt = (cnpj, cpf) => {
    const c = soNum(cnpj), f = soNum(cpf);
    if (c.length === 14) return `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}`;
    if (f.length === 11) return `${f.slice(0, 3)}.${f.slice(3, 6)}.${f.slice(6, 9)}-${f.slice(9)}`;
    return cnpj || cpf || "";
  };
  const cepFmt = (s) => { const c = soNum(s); return c.length === 8 ? `${c.slice(0, 5)}-${c.slice(5)}` : (s || ""); };
  const foneFmt = (s) => { const f = soNum(s); return f.length === 11 ? `(${f.slice(0, 2)}) ${f.slice(2, 7)}-${f.slice(7)}` : f.length === 10 ? `(${f.slice(0, 2)}) ${f.slice(2, 6)}-${f.slice(6)}` : (s || ""); };
  const nfFmt = (n) => String(soNum(n) || "0").padStart(9, "0").replace(/(\d{3})(\d{3})(\d{3})/, "$1.$2.$3");
  const dataFmt = (s) => /^\d{4}-\d\d-\d\d/.test(s || "") ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : "";
  const horaFmt = (s) => /T\d\d:\d\d/.test(s || "") ? s.slice(11, 19) : "";
  // número como está no XML ("1234.5000") -> "1.234,50"; casas mínimas e máximas preservam o que a nota traz
  function num(s, min = 2, max = min) {
    if (s == null || s === "" || isNaN(+s)) return "";
    let [i, d = ""] = String(s).replace("-", "").split(".");
    d = d.slice(0, max).replace(/0+$/, "").padEnd(min, "0");
    return (+s < 0 ? "-" : "") + i.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + (d ? "," + d : "");
  }
  const endereco = (e) => [val(e, "xLgr"), val(e, "nro"), val(e, "xCpl")].filter(Boolean).join(", ");
  const FRETE = { 0: "0 - Por conta do remetente", 1: "1 - Por conta do destinatário", 2: "2 - Por conta de terceiros", 3: "3 - Próprio, remetente", 4: "4 - Próprio, destinatário", 9: "9 - Sem frete" };

  // Transforma o XML num objeto só com o que o DANFE mostra
  function ler(xmlBruto) {
    const xml = String(xmlBruto || "");
    const inf = bloco(xml, "infNFe");
    if (!inf) throw new Error("O arquivo recebido não é o XML de uma NF-e.");
    const ide = bloco(inf, "ide"), emit = bloco(inf, "emit"), dest = bloco(inf, "dest"), tot = bloco(bloco(inf, "total"), "ICMSTot");
    const transp = bloco(inf, "transp"), transporta = bloco(transp, "transporta"), veic = bloco(transp, "veicTransp"), vol = blocos(transp, "vol");
    const eEmit = bloco(emit, "enderEmit"), eDest = bloco(dest, "enderDest"), prot = bloco(bloco(xml, "protNFe"), "infProt"), adic = bloco(inf, "infAdic");
    const chave = soNum((/<infNFe[^>]*\bId="NFe(\d{44})"/.exec(xml) || [])[1] || val(prot, "chNFe"));
    const somaVol = (tag) => { const v = vol.map((x) => +val(x, tag)).filter((n) => !isNaN(n) && n); return v.length ? String(v.reduce((a, b) => a + b, 0)) : ""; };
    const itens = blocos(inf, "det").map((d) => {
      const p = bloco(d, "prod"), imp = bloco(d, "imposto"), icms = bloco(imp, "ICMS"), ipi = bloco(imp, "IPI");
      const cst = val(icms, "CST"), csosn = val(icms, "CSOSN");
      return { codigo: val(p, "cProd"), descricao: [val(p, "xProd"), val(d, "infAdProd")].filter(Boolean).join(" - "), ncm: val(p, "NCM"),
        cst: csosn ? csosn : (val(icms, "orig") + cst), cfop: val(p, "CFOP"), un: val(p, "uCom"), qtd: val(p, "qCom"), vUnit: val(p, "vUnCom"), vTotal: val(p, "vProd"),
        bcIcms: val(icms, "vBC"), vIcms: val(icms, "vICMS"), pIcms: val(icms, "pICMS"), vIpi: val(ipi, "vIPI"), pIpi: val(ipi, "pIPI") };
    });
    return {
      chave, numero: val(ide, "nNF"), serie: val(ide, "serie"), tipo: val(ide, "tpNF"), natureza: val(ide, "natOp"), ambiente: val(ide, "tpAmb"),
      emissao: val(ide, "dhEmi") || val(ide, "dEmi"), saida: val(ide, "dhSaiEnt") || val(ide, "dSaiEnt"),
      protocolo: val(prot, "nProt"), protocoloEm: val(prot, "dhRecbto"),
      emit: { nome: val(emit, "xNome"), fantasia: val(emit, "xFant"), doc: docFmt(val(emit, "CNPJ"), val(emit, "CPF")), ie: val(emit, "IE"), iest: val(emit, "IEST"),
        endereco: endereco(eEmit), bairro: val(eEmit, "xBairro"), municipio: val(eEmit, "xMun"), uf: val(eEmit, "UF"), cep: cepFmt(val(eEmit, "CEP")), fone: foneFmt(val(eEmit, "fone")) },
      dest: { nome: val(dest, "xNome"), doc: docFmt(val(dest, "CNPJ"), val(dest, "CPF")), ie: val(dest, "IE"),
        endereco: endereco(eDest), bairro: val(eDest, "xBairro"), municipio: val(eDest, "xMun"), uf: val(eDest, "UF"), cep: cepFmt(val(eDest, "CEP")), fone: foneFmt(val(eDest, "fone")) },
      duplicatas: blocos(bloco(inf, "cobr"), "dup").map((d) => ({ numero: val(d, "nDup"), vencimento: val(d, "dVenc"), valor: val(d, "vDup") })),
      total: Object.fromEntries(["vBC", "vICMS", "vBCST", "vST", "vProd", "vFrete", "vSeg", "vDesc", "vOutro", "vIPI", "vNF"].map((k) => [k, val(tot, k)])),
      transp: { frete: FRETE[val(transp, "modFrete")] || val(transp, "modFrete"), nome: val(transporta, "xNome"), doc: docFmt(val(transporta, "CNPJ"), val(transporta, "CPF")), ie: val(transporta, "IE"),
        endereco: val(transporta, "xEnder"), municipio: val(transporta, "xMun"), uf: val(transporta, "UF"), antt: val(veic, "RNTC"), placa: val(veic, "placa"), ufPlaca: val(veic, "UF"),
        qtd: somaVol("qVol"), especie: val(vol[0], "esp"), marca: val(vol[0], "marca"), numeracao: val(vol[0], "nVol"), pesoB: somaVol("pesoB"), pesoL: somaVol("pesoL") },
      itens, infCpl: val(adic, "infCpl"), infFisco: val(adic, "infAdFisco")
    };
  }

  // ---------------------------------------------------------------- código de barras (Code 128, conjunto C: pares de dígitos)
  const C128 = ("212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 " +
    "221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 " +
    "231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 " +
    "314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 " +
    "111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 " +
    "114131 311141 411131 211412 211214 211232 2331112").split(" ");
  // devolve as larguras (em módulos) alternando barra, espaço, barra…
  function code128C(digitos) {
    const d = soNum(digitos);
    if (!d || d.length % 2) return null;
    const cods = [105];
    for (let i = 0; i < d.length; i += 2) cods.push(+d.slice(i, i + 2));
    cods.push(cods.reduce((s, c, i) => s + c * (i || 1), 0) % 103, 106);
    return cods.map((c) => C128[c]).join("").split("").map(Number);
  }

  // ---------------------------------------------------------------- desenho
  // As fontes padrão do PDF só têm Latin-1: troca os sinais que ficariam ilegíveis
  const T = (s) => String(s == null ? "" : s).replace(/[−–—]/g, "-").replace(/…/g, "...").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").replace(/[^\x20-\xff]/g, "").trim();
  const M = 6, L = 198, PAG_H = 297;                 // margem e largura útil (A4 em mm)
  const COLS = [["CÓDIGO", 16, "l"], ["DESCRIÇÃO DO PRODUTO / SERVIÇO", 52, "l"], ["NCM/SH", 13, "c"], ["CST", 8, "c"], ["CFOP", 9, "c"], ["UN", 7, "c"], ["QUANT.", 14, "r"],
    ["V. UNITÁRIO", 15, "r"], ["V. TOTAL", 15, "r"], ["BC ICMS", 13, "r"], ["V. ICMS", 11, "r"], ["V. IPI", 9, "r"], ["% ICMS", 8, "r"], ["% IPI", 8, "r"]];
  const ALT_LINHA = 2.45, FONTE_ITEM = 6;

  function montar(JsPDF, xml, opts = {}) {
    const nf = typeof xml === "string" ? ler(xml) : xml;
    const doc = new JsPDF({ unit: "mm", format: "a4", orientation: "portrait", compress: true });
    doc.setLineWidth(0.2); doc.setDrawColor(0); doc.setTextColor(0);
    const fonte = (tam, negrito) => { doc.setFont("helvetica", negrito ? "bold" : "normal"); doc.setFontSize(tam); };
    const caber = (texto, largura) => { let t = T(texto); if (doc.getTextWidth(t) <= largura) return t; while (t.length > 1 && doc.getTextWidth(t + "...") > largura) t = t.slice(0, -1); return t + "..."; };
    // caixa com rótulo pequeno em cima e o valor embaixo
    function campo(x, y, w, h, rotulo, valor, o = {}) {
      doc.rect(x, y, w, h);
      fonte(5); doc.text(T(rotulo), x + 0.8, y + 2.1);
      if (valor == null || valor === "") return;
      fonte(o.tam || 8, o.negrito !== false);
      const t = caber(valor, w - 1.6);
      if (o.alinhar === "r") doc.text(t, x + w - 0.8, y + h - 1.5, { align: "right" });
      else if (o.alinhar === "c") doc.text(t, x + w / 2, y + h - 1.5, { align: "center" });
      else doc.text(t, x + 0.8, y + h - 1.5);
    }
    const linha = (y, h, campos) => { let x = M; campos.forEach(([w, r, v, o]) => { campo(x, y, w, h, r, v, o); x += w; }); return y + h; };
    const titulo = (y, t) => { fonte(6, true); doc.text(T(t), M, y + 2.6); return y + 3.4; };
    const R = { alinhar: "r" }, C = { alinhar: "c" };

    const protocolo = nf.protocolo ? `${nf.protocolo}${nf.protocoloEm ? " - " + dataFmt(nf.protocoloEm) + " " + horaFmt(nf.protocoloEm) : ""}` : (opts.protocolo || "");
    const semProtocolo = !protocolo;

    // itens já quebrados em linhas (a descrição pode ocupar mais de uma)
    fonte(FONTE_ITEM);
    const linhasItens = nf.itens.map((it) => {
      const desc = doc.splitTextToSize(T(it.descricao), COLS[1][1] - 1.4);
      return { desc, h: desc.length * ALT_LINHA + 1.1, cel: [it.codigo, null, it.ncm, it.cst, it.cfop, it.un, num(it.qtd, 2, 4), num(it.vUnit, 2, 4), num(it.vTotal), num(it.bcIcms), num(it.vIcms), num(it.vIpi), num(it.pIcms, 0, 2), num(it.pIpi, 0, 2)] };
    });

    // cabeçalho que se repete em todas as folhas: emitente, DANFE, chave, natureza, inscrições
    const marcasFolha = [];
    function cabecalho(y) {
      const h = 31, wE = 80, wD = 34, wC = L - wE - wD;
      doc.rect(M, y, wE, h); doc.rect(M + wE, y, wD, h); doc.rect(M + wE + wD, y, wC, h);
      fonte(5); doc.text("IDENTIFICAÇÃO DO EMITENTE", M + 0.8, y + 2.1);
      fonte(10, true);
      const nome = doc.splitTextToSize(T(nf.emit.nome), wE - 4).slice(0, 2);
      let ye = y + 8; nome.forEach((l) => { doc.text(l, M + wE / 2, ye, { align: "center" }); ye += 4.2; });
      fonte(7);
      [nf.emit.endereco, [nf.emit.bairro, nf.emit.cep ? "CEP " + nf.emit.cep : ""].filter(Boolean).join(" - "), [nf.emit.municipio, nf.emit.uf].filter(Boolean).join(" - "), nf.emit.fone ? "Fone: " + nf.emit.fone : ""]
        .filter(Boolean).forEach((l) => { ye += 0.2; doc.text(caber(l, wE - 3), M + wE / 2, ye + 1.4, { align: "center" }); ye += 3.2; });
      const xd = M + wE, cx = xd + wD / 2;
      fonte(12, true); doc.text("DANFE", cx, y + 5.2, { align: "center" });
      fonte(5.5); doc.text("Documento Auxiliar da", cx, y + 8, { align: "center" }); doc.text("Nota Fiscal Eletrônica", cx, y + 10.2, { align: "center" });
      fonte(6); doc.text("0 - ENTRADA", xd + 3, y + 14.2); doc.text("1 - SAÍDA", xd + 3, y + 17);
      doc.rect(xd + wD - 10, y + 11.6, 6, 6.2); fonte(11, true); doc.text(T(nf.tipo), xd + wD - 7, y + 16.4, { align: "center" });
      fonte(9, true); doc.text("Nº " + nfFmt(nf.numero), cx, y + 22, { align: "center" }); doc.text("SÉRIE " + T(nf.serie), cx, y + 25.8, { align: "center" });
      marcasFolha.push({ pagina: doc.getNumberOfPages(), x: cx, y: y + 29.4 });   // "FOLHA n/N" entra no fim, quando N é conhecido
      const xc = xd + wD, barras = code128C(nf.chave);
      if (barras) {
        const modulos = barras.reduce((a, b) => a + b, 0), wm = Math.min(0.3, (wC - 8) / modulos);
        let xb = xc + (wC - modulos * wm) / 2;
        barras.forEach((n, i) => { if (i % 2 === 0) doc.rect(xb, y + 2, n * wm, 10.5, "F"); xb += n * wm; });
      }
      doc.line(xc, y + 14, xc + wC, y + 14);
      fonte(5); doc.text("CHAVE DE ACESSO", xc + 0.8, y + 16.2);
      fonte(7.5, true); doc.text((nf.chave.match(/.{1,4}/g) || []).join(" "), xc + wC / 2, y + 20, { align: "center" });
      doc.line(xc, y + 21.6, xc + wC, y + 21.6);
      fonte(6.5); doc.text("Consulta de autenticidade no portal nacional da NF-e", xc + wC / 2, y + 25, { align: "center" });
      doc.text("www.nfe.fazenda.gov.br/portal ou no site da Sefaz Autorizadora", xc + wC / 2, y + 28, { align: "center" });
      y += h;
      y = linha(y, 7.6, [[114, "NATUREZA DA OPERAÇÃO", nf.natureza], [84, "PROTOCOLO DE AUTORIZAÇÃO DE USO", protocolo || "não consta no XML", C]]);
      y = linha(y, 7.6, [[66, "INSCRIÇÃO ESTADUAL", nf.emit.ie], [66, "INSCRIÇÃO ESTADUAL DO SUBST. TRIBUTÁRIO", nf.emit.iest], [66, "CNPJ", nf.emit.doc]]);
      return y;
    }
    // cabeçalho da tabela de itens; devolve o y da primeira linha
    function cabecaItens(y) {
      let x = M; fonte(5, true);
      COLS.forEach(([t, w]) => { doc.rect(x, y, w, 4.2); doc.text(caber(t, w - 0.6), x + w / 2, y + 2.9, { align: "center" }); x += w; });
      return y + 4.2;
    }
    function grade(y0, y1) { let x = M; COLS.forEach(([, w]) => { doc.rect(x, y0, w, y1 - y0); x += w; }); }
    function desenharItem(it, y) {
      let x = M; fonte(FONTE_ITEM);
      COLS.forEach(([, w, al], i) => {
        if (i === 1) it.desc.forEach((l, k) => doc.text(l, x + 0.7, y + 2.4 + k * ALT_LINHA));
        else if (it.cel[i]) { const t = caber(it.cel[i], w - 1); doc.text(t, al === "r" ? x + w - 0.6 : al === "c" ? x + w / 2 : x + 0.7, y + 2.4, { align: al === "r" ? "right" : al === "c" ? "center" : "left" }); }
        x += w;
      });
    }

    // ---- primeira folha, parte fixa (devolve onde a tabela de itens começa)
    function inicioFolha1() {
      let y = M;
      {
        // canhoto destacável
        const hc = 16, wn = 40, wr = L - wn;
        doc.rect(M, y, wr, hc / 2); doc.rect(M, y + hc / 2, 38, hc / 2); doc.rect(M + 38, y + hc / 2, wr - 38, hc / 2); doc.rect(M + wr, y, wn, hc);
        fonte(5.5);
        doc.text(doc.splitTextToSize(T(`RECEBEMOS DE ${nf.emit.nome} OS PRODUTOS E/OU SERVIÇOS CONSTANTES DA NOTA FISCAL ELETRÔNICA INDICADA AO LADO. EMISSÃO: ${dataFmt(nf.emissao)}  VALOR TOTAL: R$ ${num(nf.total.vNF)}  DESTINATÁRIO: ${nf.dest.nome}`), wr - 2).slice(0, 3), M + 1, y + 2.5);
        fonte(5); doc.text("DATA DE RECEBIMENTO", M + 0.8, y + hc / 2 + 2.1); doc.text("IDENTIFICAÇÃO E ASSINATURA DO RECEBEDOR", M + 38.8, y + hc / 2 + 2.1);
        fonte(11, true); doc.text("NF-e", M + wr + wn / 2, y + 5, { align: "center" });
        fonte(9, true); doc.text("Nº " + nfFmt(nf.numero), M + wr + wn / 2, y + 9.8, { align: "center" }); doc.text("SÉRIE " + T(nf.serie), M + wr + wn / 2, y + 13.8, { align: "center" });
        doc.setLineDashPattern([1, 1], 0); doc.line(M, y + hc + 1.6, M + L, y + hc + 1.6); doc.setLineDashPattern([], 0);
      }
      y += 16 + 3.2;
      const h = 7.6;
      const dups = nf.duplicatas.map((d) => `${d.numero ? d.numero + " - " : ""}${dataFmt(d.vencimento)} - R$ ${num(d.valor)}`);
      fonte(7);
      const linhasDup = dups.length ? doc.splitTextToSize(T(dups.join("   |   ")), L - 2) : [];
      const hDup = dups.length ? Math.max(6, linhasDup.length * 3 + 2.4) : 0;
      y = cabecalho(y);
      y = titulo(y, "DESTINATÁRIO / REMETENTE");
      y = linha(y, h, [[118, "NOME / RAZÃO SOCIAL", nf.dest.nome], [46, "CNPJ / CPF", nf.dest.doc], [34, "DATA DA EMISSÃO", dataFmt(nf.emissao), C]]);
      y = linha(y, h, [[96, "ENDEREÇO", nf.dest.endereco], [46, "BAIRRO / DISTRITO", nf.dest.bairro], [22, "CEP", nf.dest.cep], [34, "DATA DA SAÍDA", dataFmt(nf.saida), C]]);
      y = linha(y, h, [[80, "MUNICÍPIO", nf.dest.municipio], [38, "FONE / FAX", nf.dest.fone], [10, "UF", nf.dest.uf, C], [36, "INSCRIÇÃO ESTADUAL", nf.dest.ie], [34, "HORA DA SAÍDA", horaFmt(nf.saida), C]]);
      if (dups.length) {
        y = titulo(y, "FATURA / DUPLICATAS");
        doc.rect(M, y, L, hDup); fonte(7); doc.text(linhasDup, M + 1, y + 3.2); y += hDup;
      }
      y = titulo(y, "CÁLCULO DO IMPOSTO");
      const t = nf.total, w5 = L / 5, w6 = L / 6;
      y = linha(y, h, [[w5, "BASE DE CÁLCULO DO ICMS", num(t.vBC), R], [w5, "VALOR DO ICMS", num(t.vICMS), R], [w5, "BASE DE CÁLC. ICMS S.T.", num(t.vBCST), R], [w5, "VALOR DO ICMS SUBSTITUIÇÃO", num(t.vST), R], [w5, "VALOR TOTAL DOS PRODUTOS", num(t.vProd), R]]);
      y = linha(y, h, [[w6, "VALOR DO FRETE", num(t.vFrete), R], [w6, "VALOR DO SEGURO", num(t.vSeg), R], [w6, "DESCONTO", num(t.vDesc), R], [w6, "OUTRAS DESPESAS", num(t.vOutro), R], [w6, "VALOR TOTAL DO IPI", num(t.vIPI), R], [w6, "VALOR TOTAL DA NOTA", num(t.vNF), R]]);
      y = titulo(y, "TRANSPORTADOR / VOLUMES TRANSPORTADOS");
      const tr = nf.transp;
      y = linha(y, h, [[70, "NOME / RAZÃO SOCIAL", tr.nome], [40, "FRETE POR CONTA", tr.frete, { tam: 6.5 }], [20, "CÓDIGO ANTT", tr.antt], [20, "PLACA DO VEÍCULO", tr.placa], [8, "UF", tr.ufPlaca, C], [40, "CNPJ / CPF", tr.doc]]);
      y = linha(y, h, [[90, "ENDEREÇO", tr.endereco], [60, "MUNICÍPIO", tr.municipio], [8, "UF", tr.uf, C], [40, "INSCRIÇÃO ESTADUAL", tr.ie]]);
      y = linha(y, h, [[24, "QUANTIDADE", num(tr.qtd, 0, 3), R], [34, "ESPÉCIE", tr.especie], [34, "MARCA", tr.marca], [38, "NUMERAÇÃO", tr.numeracao], [34, "PESO BRUTO", num(tr.pesoB, 3), R], [34, "PESO LÍQUIDO", num(tr.pesoL, 3), R]]);
      y = titulo(y, "DADOS DOS PRODUTOS / SERVIÇOS");
      return cabecaItens(y);
    }

    // ---- distribuição dos itens pelas folhas
    const H_ADIC = 27, yAdic = PAG_H - M - H_ADIC - 3.4;       // dados adicionais: rodapé da primeira folha
    const y1 = inicioFolha1(), fimDemais = PAG_H - M;
    const yDemais = M + 31 + 7.6 * 2 + 3.4 + 4.2;
    const folhas = [[]];
    let y = y1, fim = yAdic;
    linhasItens.forEach((it) => {
      if (y + it.h > fim) { folhas.push([]); y = yDemais; fim = fimDemais; }
      folhas[folhas.length - 1].push(it); y += it.h;
    });

    folhas.forEach((lista, i) => {
      if (i) doc.addPage();
      let yy;
      if (i === 0) yy = y1;
      else { yy = cabecalho(M); yy = titulo(yy, "DADOS DOS PRODUTOS / SERVIÇOS (continuação)"); yy = cabecaItens(yy); }
      const topo = yy, base = i === 0 ? yAdic : fimDemais;
      lista.forEach((it) => { desenharItem(it, yy); yy += it.h; });
      grade(topo, base);
      if (i === 0) {
        let ya = titulo(yAdic, "DADOS ADICIONAIS");
        const wI = 132;
        doc.rect(M, ya, wI, H_ADIC); doc.rect(M + wI, ya, L - wI, H_ADIC);
        fonte(5); doc.text("INFORMAÇÕES COMPLEMENTARES", M + 0.8, ya + 2.1); doc.text("RESERVADO AO FISCO", M + wI + 0.8, ya + 2.1);
        const escrever = (texto, x, w) => {
          if (!texto) return;
          for (const tam of [6.5, 6, 5.5, 5, 4.5]) {
            fonte(tam); const passo = tam * 0.4, cabe = Math.floor((H_ADIC - 3.4) / passo), ls = doc.splitTextToSize(T(texto), w - 1.6);
            if (ls.length <= cabe || tam === 4.5) { doc.text(ls.slice(0, cabe), x + 0.8, ya + 3.2 + passo, { lineHeightFactor: 1.13 }); break; }
          }
        };
        escrever([nf.infCpl, folhas.length > 1 ? `Continua em mais ${folhas.length - 1} folha(s).` : ""].filter(Boolean).join(" "), M, wI);
        escrever(nf.infFisco, M + wI, L - wI);
      }
      // marca d'água quando o documento não vale como nota autorizada
      const marca = opts.cancelada ? "NF CANCELADA" : nf.ambiente === "2" ? "SEM VALOR FISCAL" : semProtocolo ? "SEM PROTOCOLO" : "";
      if (marca) {
        doc.saveGraphicsState(); doc.setGState(new doc.GState({ opacity: 0.16 }));
        fonte(62, true); doc.setTextColor(200, 0, 0); doc.text(marca, 105, 190, { align: "center", angle: 45 });
        doc.restoreGraphicsState(); doc.setTextColor(0);
      }
    });
    marcasFolha.forEach((m, i) => { doc.setPage(m.pagina); fonte(7, true); doc.text(`FOLHA ${i + 1}/${marcasFolha.length}`, m.x, m.y, { align: "center" }); });
    doc.setProperties({ title: `NF ${soNum(nf.numero)} - ${T(nf.dest.nome)}`, subject: "DANFE", creator: "Mix Clientes" });
    return doc;
  }

  const nomeArquivo = (nf) => `NF ${soNum(nf.numero) || "sem numero"}${nf.dest && nf.dest.nome ? " - " + T(nf.dest.nome).replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 50) : ""}.pdf`;

  const api = { ler, montar, nomeArquivo, code128C };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.MixDanfe = api;
})(typeof window !== "undefined" ? window : globalThis);
