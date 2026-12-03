/* =====================================================================
   Mix Campo v2 — camada de dados
   Guarda os dados no aparelho (IndexedDB) e baixa do Supabase só o que mudou:
   - cadastros (clientes, roteiros, metas): baixados de novo apenas quando a
     base foi recarregada (tabelas *_meta) ou quando a cópia fica velha;
   - movimento (entregas, visitas do promotor): só as linhas alteradas desde
     a última leitura (coluna atualizado_em);
   - presenças: só ontem e hoje; pedidos do mês: sempre (tabela pequena).
   Sem conexão, o app continua mostrando a última cópia salva.
   ===================================================================== */
(function (global) {
  const HORA = 3600e3;
  const COLS = {
    clientes: "codcli,cliente,fantasia,cnpj_cpf,endereco,numero,bairro,cidade,uf,telefone,cod_vendedor,vendedor,cod_supervisor,supervisor,ultima_compra,dias_sem_comprar",
    lojas_geo: "codcli,lat,lng,raio_m,origem",
    roteiro_vendedor: "codcli,cod_vendedor,vendedor,cod_supervisor,proxima_visita,periodicidade,sequencia_visita,horario_visita,dia_semana",
    roteiro: "codcli,cliente,fantasia,cod_vendedor,cod_supervisor,cod_promotor,promotor,proxima_visita,periodicidade,sequencia_visita,horario_visita",
    pedidos_mes: "numped,data,hora,codcli,cod_vendedor,cod_supervisor,valor,posicao",
    presencas: "codcli,cod_vendedor,cod_supervisor,user_id,data,inicio,fim,duracao_seg,distancia_m"
  };
  // Cadastros: recarrega se a base mudou (meta) ou se a cópia passou da idade máxima.
  const CADASTROS = [
    { nome: "clientes", meta: "clientes", idade: 12 * HORA },
    { nome: "roteiro_vendedor", meta: "roteiro_vendedor", idade: 12 * HORA },
    { nome: "roteiro", meta: "roteiro", idade: 12 * HORA },
    { nome: "lojas_geo", meta: null, idade: 6 * HORA }
  ];
  const IDADE_COMPLETA = 6 * HORA;      // movimento: recarga completa (pega exclusões na origem)
  const IDADE_METAS_VEND = 1 * HORA;

  // ---------------------------------------------------------------- armazenamento
  function armazemIndexedDB(nomeBanco) {
    let dbp = null;
    const abrir = () => dbp || (dbp = new Promise((res) => {
      try {
        const r = global.indexedDB.open(nomeBanco, 1);
        r.onupgradeneeded = () => r.result.createObjectStore("kv");
        r.onsuccess = () => res(r.result);
        r.onerror = () => res(null);
        r.onblocked = () => res(null);
      } catch (_) { res(null); }
    }));
    const op = async (modo, fn) => {
      const db = await abrir();
      if (!db) return undefined;
      return new Promise((res) => {
        try {
          const tx = db.transaction("kv", modo);
          const rq = fn(tx.objectStore("kv"));
          tx.oncomplete = () => res(rq && rq.result);
          tx.onerror = tx.onabort = () => res(undefined);
        } catch (_) { res(undefined); }
      });
    };
    return {
      ler: (k) => op("readonly", (s) => s.get(k)),
      gravar: (k, v) => op("readwrite", (s) => s.put(v, k)),
      apagarTudo: () => op("readwrite", (s) => s.clear())
    };
  }
  function armazemMemoria() {
    const m = new Map();
    return {
      ler: async (k) => m.get(k),
      gravar: async (k, v) => { m.set(k, JSON.parse(JSON.stringify(v))); },
      apagarTudo: async () => { m.clear(); },
      _m: m
    };
  }
  const armazemPadrao = () => (global.indexedDB ? armazemIndexedDB("mixcampo-v2") : armazemMemoria());

  // ---------------------------------------------------------------- utilidades
  const maxTexto = (rows, campo, piso) => rows.reduce((mx, r) => (r[campo] && String(r[campo]) > mx ? String(r[campo]) : mx), piso || "");
  function mesclar(antigas, novas, chave) {
    const mapa = new Map(antigas.map((r) => [chave(r), r]));
    novas.forEach((r) => mapa.set(chave(r), r));
    return [...mapa.values()];
  }

  /**
   * o = { sb, uid, hoje(): "AAAA-MM-DD", addDias(iso, n), agora?(): ms, armazem? }
   * sincronizar({ forcar }) devolve um retrato com todas as tabelas + info da carga.
   */
  function criar(o) {
    const sb = o.sb, agora = o.agora || (() => Date.now());
    const arm = o.armazem || armazemPadrao();
    const K = (n) => `u:${o.uid}:${n}`;
    const estado = { baixadas: [], linhasBaixadas: 0, metas: {}, em: null };

    async function tudo(tabela, cols, filtro, ordem) {
      const out = []; const PAGE = 1000;
      for (let de = 0; ; de += PAGE) {
        let q = sb.from(tabela).select(cols);
        if (filtro) q = filtro(q);
        if (ordem) q = q.order(ordem);
        const { data, error } = await q.range(de, de + PAGE - 1);
        if (error) { if (/does not exist|schema cache|relation/i.test(error.message)) return []; throw new Error(error.message); }
        out.push(...data);
        if (data.length < PAGE) break;
      }
      estado.baixadas.push(tabela); estado.linhasBaixadas += out.length;
      return out;
    }

    // Data da última carga de cada base (uma linha por tabela *_meta — consulta minúscula).
    async function lerMetas() {
      const um = (t) => sb.from(t).select("atualizado_em").eq("id", 1).maybeSingle().then((r) => (r.error ? undefined : (r.data && r.data.atualizado_em) || null), () => undefined);
      const vendas = sb.from("vendas_meta").select("origem,atualizado_em").then((r) => (r.error ? undefined : (r.data || []).map((x) => `${x.origem}:${x.atualizado_em}`).sort().join("|") || null), () => undefined);
      const [clientes, roteiro, roteiro_vendedor, mix, v] = await Promise.all([um("clientes_meta"), um("roteiro_meta"), um("roteiro_vendedor_meta"), um("mix_meta"), vendas]);
      return { clientes, roteiro, roteiro_vendedor, mix, vendas: v };
    }

    const velho = (c, idade) => !c || agora() - c.em > idade;
    // meta === undefined: não deu para ler (sem rede / sem permissão) -> não força recarga por isso.
    const mudou = (c, meta) => meta !== undefined && meta !== null && (!c || c.ver !== meta);

    async function cadastro(def, metas, forcar) {
      const c = await arm.ler(K(def.nome));
      const meta = def.meta ? metas[def.meta] : undefined;
      if (!forcar && c && !velho(c, def.idade) && !mudou(c, meta)) return c.rows;
      const rows = await tudo(def.nome, COLS[def.nome], null, def.nome === "lojas_geo" ? "codcli" : "id");
      await arm.gravar(K(def.nome), { em: agora(), ver: meta ?? (c && c.ver) ?? null, rows });
      return rows;
    }

    async function metasClientes(metas, forcar) {
      const c = await arm.ler(K("metas_clientes"));
      const ver = `${o.hoje().slice(0, 7)}|${metas.vendas ?? (c ? c.verVendas : "")}`;
      if (!forcar && c && !velho(c, 12 * HORA) && (metas.vendas === undefined || c.ver === ver)) return c.rows;
      // o servidor devolve no máximo 1000 linhas por chamada: busca página a página
      const rows = [];
      for (let de = 0; ; de += 1000) {
        const r = await sb.rpc("metas_clientes").order("codcli").range(de, de + 999);
        if (r.error) { if (c) return c.rows; return []; }
        rows.push(...(r.data || []));
        if (!r.data || r.data.length < 1000) break;
      }
      estado.baixadas.push("metas_clientes"); estado.linhasBaixadas += rows.length;
      await arm.gravar(K("metas_clientes"), { em: agora(), ver, verVendas: metas.vendas ?? null, rows });
      return rows;
    }

    async function metasVendedor(forcar) {
      const mes = o.hoje().slice(0, 8) + "01";
      const c = await arm.ler(K("metas_vendedor"));
      if (!forcar && c && c.ver === mes && !velho(c, IDADE_METAS_VEND)) return c.rows;
      const rows = await tudo("metas_vendedor", "*", (q) => q.eq("mes", mes));
      await arm.gravar(K("metas_vendedor"), { em: agora(), ver: mes, rows });
      return rows;
    }

    // Tabelas com atualizado_em: completa de tempos em tempos, e no intervalo só o que mudou.
    async function movimento(nome, campoData, desde, forcar) {
      const c = await arm.ler(K(nome));
      const completa = forcar || !c || agora() - c.completaEm > IDADE_COMPLETA || c.desde > desde;
      let rows, completaEm;
      if (completa) {
        rows = await tudo(nome, "*", (q) => q.gte(campoData, desde));
        completaEm = agora();
      } else {
        const novas = c.max ? await tudo(nome, "*", (q) => q.gte(campoData, desde).gt("atualizado_em", c.max)) : await tudo(nome, "*", (q) => q.gte(campoData, desde));
        rows = (c.max ? mesclar(c.rows, novas, (r) => r.chave) : novas).filter((r) => String(r[campoData]) >= desde);
        completaEm = c.max ? c.completaEm : agora();
      }
      await arm.gravar(K(nome), { em: agora(), completaEm, desde, max: maxTexto(rows, "atualizado_em", ""), rows });
      return rows;
    }

    async function presencas(desde, forcar) {
      const c = await arm.ler(K("presencas"));
      const completa = forcar || !c || agora() - c.completaEm > IDADE_COMPLETA || c.desde > desde;
      let rows, completaEm;
      if (completa) {
        rows = await tudo("presencas", COLS.presencas, (q) => q.gte("data", desde));
        completaEm = agora();
      } else {
        const ontem = o.addDias(o.hoje(), -1);
        const novas = await tudo("presencas", COLS.presencas, (q) => q.gte("data", ontem));
        rows = c.rows.filter((r) => String(r.data) < ontem && String(r.data) >= desde).concat(novas);
        completaEm = c.completaEm;
      }
      await arm.gravar(K("presencas"), { em: agora(), completaEm, desde, rows });
      return rows;
    }

    async function simples(nome, carregador) {
      const rows = await carregador();
      await arm.gravar(K(nome), { em: agora(), rows });
      return rows;
    }

    /** Última cópia salva no aparelho (ou null se este usuário nunca carregou aqui). */
    async function doCache() {
      const nomes = ["app_config", "clientes", "lojas_geo", "roteiro_vendedor", "roteiro", "pedidos_mes", "presencas", "entregas", "promotor_visitas", "metas_vendedor", "metas_clientes", "_info"];
      const lidos = await Promise.all(nomes.map((n) => arm.ler(K(n))));
      const c = Object.fromEntries(nomes.map((n, i) => [n, lidos[i]]));
      if (!c.clientes || !c._info) return null;
      const rows = (n) => (c[n] && c[n].rows) || [];
      return {
        cfg: c.app_config ? c.app_config.rows : null,
        clientes: rows("clientes"), geo: rows("lojas_geo"), rotVend: rows("roteiro_vendedor"), rotProm: rows("roteiro"),
        pedidos: rows("pedidos_mes"), presencas: rows("presencas"), entregas: rows("entregas"), promVisitas: rows("promotor_visitas"),
        metasV: rows("metas_vendedor"), metasCli: rows("metas_clientes"),
        em: c._info.em, metas: c._info.metas || {}, doCache: true
      };
    }

    let emAndamento = null;
    function sincronizar(opts) {
      if (emAndamento) return emAndamento;                 // nunca duas cargas ao mesmo tempo
      emAndamento = sincronizarDeFato(opts || {}).finally(() => { emAndamento = null; });
      return emAndamento;
    }

    async function sincronizarDeFato({ forcar }) {
      estado.baixadas = []; estado.linhasBaixadas = 0;
      const d35 = o.addDias(o.hoje(), -35), d7 = o.addDias(o.hoje(), -7);
      const metas = await lerMetas();
      const [cfg, clientes, rotVend, rotProm, geo, pedidos, pres, entregas, promVisitas, metasV, metasCli] = await Promise.all([
        sb.from("app_config").select("*").eq("id", 1).maybeSingle().then(async (r) => { if (r.data) await arm.gravar(K("app_config"), { em: agora(), rows: r.data }); return r.data || ((await arm.ler(K("app_config"))) || {}).rows || null; }),
        cadastro(CADASTROS[0], metas, forcar),
        cadastro(CADASTROS[1], metas, forcar),
        cadastro(CADASTROS[2], metas, forcar),
        cadastro(CADASTROS[3], metas, forcar),
        simples("pedidos_mes", () => tudo("pedidos_mes", COLS.pedidos_mes)),
        presencas(d35, forcar),
        movimento("entregas", "data_ref", d7, forcar),
        movimento("promotor_visitas", "data", d7, forcar),
        metasVendedor(forcar),
        metasClientes(metas, forcar)
      ]);
      // guarda a última data conhecida de cada base (se uma leitura falhou, mantém a anterior)
      const ant = (await arm.ler(K("_info"))) || {};
      const metasOk = Object.fromEntries(Object.keys(metas).map((k) => [k, metas[k] === undefined ? (ant.metas || {})[k] ?? null : metas[k]]));
      estado.metas = metasOk; estado.em = agora();
      await arm.gravar(K("_info"), { em: estado.em, metas: metasOk });
      return { cfg, clientes, geo, rotVend, rotProm, pedidos, presencas: pres, entregas, promVisitas, metasV, metasCli,
        em: estado.em, metas: metasOk, doCache: false, baixadas: estado.baixadas.slice(), linhasBaixadas: estado.linhasBaixadas };
    }

    /** Atualiza a geolocalização de uma loja na cópia local (depois de "salvar local da loja"). */
    async function gravarGeo(g) {
      const c = await arm.ler(K("lojas_geo"));
      if (!c) return;
      c.rows = mesclar(c.rows, [g], (r) => r.codcli);
      await arm.gravar(K("lojas_geo"), c);
    }

    /** Cache genérico por versão (usado pelo histórico de compras / mix do vendedor). */
    async function comVersao(nome, ver, carregador) {
      const c = await arm.ler(K(nome));
      if (c && ver && c.ver === ver && !velho(c, 24 * HORA)) return c.rows;
      const rows = await carregador();
      if (ver) await arm.gravar(K(nome), { em: agora(), ver, rows });
      return rows;
    }

    return { sincronizar, doCache, gravarGeo, comVersao, estado, apagarTudo: () => arm.apagarTudo(), _tudo: tudo };
  }

  const API = { criar, armazemMemoria, armazemIndexedDB, _mesclar: mesclar, _maxTexto: maxTexto };
  if (typeof module !== "undefined" && module.exports) module.exports = API;
  global.MixDados = API;
})(typeof window !== "undefined" ? window : globalThis);
