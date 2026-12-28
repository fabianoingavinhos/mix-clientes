/* =====================================================================
   Mix Campo — app do vendedor e do supervisor
   Início (missões do dia), roteiro do vendedor, roteiro do promotor, entregas,
   desempenho (visitas presenciais e positivação), oportunidades/estoque e equipe.
   A visita presencial é registrada sozinha: 3 min dentro do raio da loja.
   ===================================================================== */
(async () => {
  const { sb, esc, el, fmtBRL, fmtInt, fmtDate } = Mix;
  const C = window.AppCalc;
  const root = el("root");
  const hoje = () => C.isoLocal();
  const brl = (v) => fmtBRL.format(Math.round(+v || 0)).replace(/,00$/, "");
  const pct = (v) => Math.round((+v || 0) * 100) + "%";
  const hm = (ts) => ts ? new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "—";
  const dur = (s) => { s = Math.round(+s || 0); const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}` : `${m} min`; };
  const toast = (t, k) => Mix.toast(t, k);
  const LS = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (_) { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} } };

  if (!sb) { root.innerHTML = `<div class="ap-main"><div class="msg err">config.js sem Supabase configurado.</div></div>`; return; }

  // ------------------------------------------------------------------ login
  let ctx = await Mix.getSessionProfile();
  // v2: sem conexão, a consulta do perfil falha; se a sessão ainda existe no aparelho, usa o perfil salvo.
  // (só afeta a tela — quem decide o que cada um pode ler continua sendo o banco)
  if (ctx) LS.set("mc2.perfil", ctx.profile);
  else {
    try {
      const { data: { session } } = await sb.auth.getSession();
      const salvo = LS.get("mc2.perfil", null);
      if (session && salvo && salvo.id === session.user.id) ctx = { session, profile: salvo };
    } catch (_) {}
  }
  if (!ctx) {
    root.innerHTML = `
      <div class="login-app">
        <form class="card login-card" id="lf" style="width:100%;max-width:360px;padding:22px">
          <div class="brand" style="display:flex;gap:10px;align-items:center;margin-bottom:14px"><div class="mark" style="background:var(--brand);color:#fff;border-radius:10px;width:42px;height:42px;display:grid;place-items:center;font-weight:800">M</div>
            <div><b>Mix Campo</b><div class="muted" style="font-size:13px">Vendedores e supervisores</div></div></div>
          <div class="field"><label>Usuário</label><input type="text" id="lu" autocomplete="username" autocapitalize="none" required></div>
          <div class="field"><label>Senha</label><input type="password" id="lp" autocomplete="current-password" required></div>
          <div id="lm"></div>
          <button class="btn block" id="lb">Entrar</button>
          ${window.Capacitor ? "" : `<a href="baixar.html" style="display:block;text-align:center;margin-top:14px;font-size:14px">📲 Baixar o app para Android</a>`}
        </form>
      </div>`;
    el("lf").onsubmit = async (e) => {
      e.preventDefault(); el("lb").disabled = true;
      try { await Mix.login(el("lu").value, el("lp").value); location.reload(); }
      catch (err) { Mix.showMsg(el("lm"), err.message, "err"); el("lb").disabled = false; }
    };
    return;
  }
  const P = ctx.profile;
  const SUP = P.role !== "vendedor";
  // Perfil Financeiro (cobrança): não tem carteira; vê só as rotinas marcadas em Administração > Usuários.
  const FIN = P.role === "financeiro";
  const PERM = (r) => P.role === "admin" || (Array.isArray(P.permissoes) && P.permissoes.includes(r));
  const FIN_INI = PERM("canhotos") ? "canhotos" : PERM("cobranca") ? "cobranca" : PERM("monitor_entregas") ? "motoristas" : PERM("ponto") ? "pg/ponto.html" : "canhotos";
  const COB = !FIN || PERM("cobranca");   // tela Cobrança: todos os perfis de venda (cada um na sua carteira) e o Financeiro com a rotina marcada
  const rotaOk = (r) => { r = r || (FIN ? FIN_INI : "inicio"); return FIN && !(["canhotos", "motoristas", "cobranca", "mais", "avisos"].includes(r) || (PERM("ponto") && r.startsWith("pg/ponto.html"))) ? FIN_INI : r; };

  // ------------------------------------------------------------------ estado
  const S = {
    cfg: { raio_padrao_m: 80, permanencia_min: 3, hora_inicio: 6, hora_fim: 20, dias_uteis: "1,2,3,4,5,6" },
    sel: SUP ? LS.get("mc.sel", "") : String(P.cod_vendedor),
    clientes: [], cli: new Map(), geo: new Map(), rotVend: [], rotProm: [], pedidos: [], presencas: [], entregas: [], promVisitas: [],
    metasV: [], metaCalc: new Map(), notifs: [], mix: null, carregadoEm: null, erroCarga: null, metas: {}, offline: false, doCache: false, comp: null, can: null,
    rota: rotaOk(decodeURIComponent(location.hash.replace("#", ""))), promDia: hoje(), entFiltro: "todos", entDias: 1, desPeriodo: "hoje", oppFiltro: "roteiro"
  };

  async function tudo(tabela, cols, filtro) {
    const out = []; const PAGE = 1000;
    for (let de = 0; ; de += PAGE) {
      let q = sb.from(tabela).select(cols).range(de, de + PAGE - 1);
      if (filtro) q = filtro(q);
      const { data, error } = await q;
      if (error) { if (/does not exist|schema cache|relation/i.test(error.message)) return []; throw error; }
      out.push(...data);
      if (data.length < PAGE) break;
    }
    return out;
  }

  // v2: os dados ficam guardados no aparelho e só o que mudou é baixado (ver dados.js).
  const D = MixDados.criar({ sb, uid: P.id, hoje, addDias: C.addDias });
  function aplicar(d) {
    if (d.cfg) Object.assign(S.cfg, d.cfg);
    S.clientes = d.clientes; S.cli = new Map(d.clientes.map((c) => [c.codcli, c]));
    S.geo = new Map(d.geo.map((g) => [g.codcli, g]));
    Object.assign(S, { rotVend: d.rotVend, rotProm: d.rotProm, pedidos: d.pedidos, presencas: d.presencas, entregas: d.entregas, promVisitas: d.promVisitas, metasV: d.metasV });
    S.metaCalc = new Map();
    const pctV = (Mix.cfg.METAS && Mix.cfg.METAS.valor) ?? 15;
    d.metasCli.forEach((r) => { const k = Number(r.cod_vendedor); if (k) S.metaCalc.set(k, (S.metaCalc.get(k) || 0) + (+r.base_valor || 0) * (1 + pctV / 100)); });
    S.carregadoEm = new Date(d.em); S.metas = d.metas || {}; S.doCache = !!d.doCache;
  }
  async function carregar(opts) {
    if (FIN) { S.carregadoEm = new Date(); S.erroCarga = null; await carregarAvisos(); return; }   // sem carteira: nada de vendas para baixar
    try {
      aplicar(await D.sincronizar(opts));
      S.erroCarga = null; S.offline = false;
    } catch (e) {
      // sem rede ou banco fora do ar: continua com a última cópia salva
      S.offline = !!S.carregadoEm; S.erroCarga = S.carregadoEm ? null : e.message;
    }
    await carregarAvisos();
    await carregarExtras();
  }

  // ---- Acompanhamento: vínculo do Telegram, contatos registrados (60 dias) e títulos vencidos por cliente.
  // Tudo opcional: se o banco ainda não tem essas tabelas, as telas seguem funcionando sem elas.
  const X = { tg: null, tgCodigo: null, contatos: [], titulos: new Map(), v3m: null, ativ: null, semTabelas: false };
  async function carregarExtras() {
    if (FIN) return;
    try {
      const desde = new Date(Date.now() - 60 * 864e5).toISOString();
      const [tg, contatos, meta] = await Promise.all([
        sb.from("telegram_vinculos").select("chat_id,vinculado_em").eq("user_id", P.id).maybeSingle(),
        tudo("contatos_cliente", "*", (q) => q.gte("criado_em", desde).order("id")),
        sb.from("titulos_vencidos_meta").select("atualizado_em").eq("id", 1).maybeSingle()
      ]);
      X.semTabelas = !!(tg.error && /does not exist|schema cache|relation/i.test(tg.error.message));
      X.tg = tg.data || null; X.contatos = contatos;
      if (meta.data && meta.data.atualizado_em) {
        const tit = await D.comVersao("titulos", meta.data.atualizado_em, () => tudo("titulos_vencidos", "codcli,qtd,valor,dias_atraso,mais_antigo,bloqueado"));
        X.titulos = new Map(tit.map((x) => [Number(x.codcli), x]));
      }
    } catch (_) { /* sem rede: fica com o que já tinha */ }
  }
  const lembretes = () => X.contatos.filter((k) => k.user_id === P.id && k.retornar_em && k.retornar_em <= hoje() && !k.lembrete_feito_em).sort((a, b) => String(a.retornar_em).localeCompare(String(b.retornar_em)));
  // o sino soma avisos não lidos e lembretes vencendo hoje
  const pendencias = () => S.notifs.filter((n) => !n.lida_em).length + lembretes().length;
  const tgLigado = () => !!(X.tg && X.tg.chat_id);

  async function carregarAvisos() {
    const { data } = await sb.from("notificacoes").select("*").eq("user_id", P.id).order("criado_em", { ascending: false }).limit(60);
    if (data) S.notifs = data;
  }

  // ------------------------------------------------------------------ escopo (vendedor / equipe)
  function vendedores() {
    const m = new Map();
    S.clientes.forEach((c) => { if (c.cod_vendedor != null) m.set(Number(c.cod_vendedor), c.vendedor || "Vendedor " + c.cod_vendedor); });
    return [...m.entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1]), "pt-BR"));
  }
  const cods = () => S.sel ? [Number(S.sel)] : vendedores().map(([c]) => c);
  const doEscopo = (x) => cods().includes(Number(x.cod_vendedor));
  const metaDe = (cs) => cs.reduce((a, c) => {
    const w = S.metasV.find((m) => Number(m.cod_vendedor) === c);
    a.valor += +(w?.meta_valor ?? S.metaCalc.get(c) ?? 0); a.positivacao += +(w?.meta_positivacao || 0); a.visitas += +(w?.meta_visitas || 0);
    if (w) a.origem = "winthor"; return a;
  }, { valor: 0, positivacao: 0, visitas: 0, origem: "calculada" });
  const dados = () => ({ rotVend: S.rotVend, rotProm: S.rotProm, pedidos: S.pedidos, presencas: S.presencas.filter((p) => p.cod_vendedor != null), entregas: S.entregas, promVisitas: S.promVisitas, clientes: S.clientes });
  const resumoDia = (dia, cs = cods()) => C.resumo(cs, dia, dados(), metaDe(cs), S.cfg);
  const nomeCli = (codcli) => { const c = S.cli.get(codcli); return c ? (c.fantasia || c.cliente) : "Cliente " + codcli; };
  const minPerm = () => (S.cfg.permanencia_min || 3) * 60;
  const visitouPres = (codcli, dia) => S.presencas.find((p) => p.codcli === codcli && p.data === dia && p.cod_vendedor != null && doEscopo(p) && p.duracao_seg >= minPerm());
  const pedidosDe = (codcli, dia) => S.pedidos.filter((p) => p.codcli === codcli && (!dia || p.data === dia));
  const corPct = (v) => v >= 1 ? "ok" : v >= .8 ? "warn" : "bad";
  const barra = (v, marca) => `<div class="pbar ${corPct(v)}"><div style="width:${Math.min(100, Math.round(v * 100))}%"></div>${marca != null ? `<span class="mk" style="left:${Math.min(100, Math.round(marca * 100))}%"></span>` : ""}</div>`;

  // ------------------------------------------------------------------ GPS: presença automática
  const G = { watch: null, pos: null, loja: null, desde: null, ultimoEnvio: 0, status: "off", msg: "", pendentes: LS.get("mc.pend", []) };
  const dist = (a, b, c, d) => { const R = 6371000, r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r; const h = Math.sin(x / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(y / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
  function lojaProxima(lat, lng) {
    let best = null;
    for (const [codcli, g] of S.geo) {
      if (!S.cli.has(codcli)) continue;
      const d = dist(lat, lng, g.lat, g.lng);
      if (!best || d < best.d) best = { codcli, d, raio: g.raio_m || S.cfg.raio_padrao_m || 80 };
    }
    return best;
  }
  async function enviarPresenca(p) {
    const { error } = await sb.rpc("app_registrar_presenca", p);
    if (error) { if (!/carteira|inválido|encontrado/.test(error.message)) { G.pendentes.push(p); LS.set("mc.pend", G.pendentes.slice(-200)); } return false; }
    return true;
  }
  async function reenviarPendentes() {
    if (!G.pendentes.length || !navigator.onLine) return;
    const fila = G.pendentes.splice(0); LS.set("mc.pend", []);
    for (const p of fila) await enviarPresenca(p);
  }
  function onPos(pos) {
    const { latitude: lat, longitude: lng, accuracy } = pos.coords;
    G.pos = { lat, lng, acc: accuracy, em: Date.now() };
    avaliar(lat, lng, accuracy);
  }
  // Reavalia a cada 30 s com a última posição: parado na loja o GPS pode não mandar leitura nova
  setInterval(() => { if (G.pos && Date.now() - G.pos.em < 10 * 60000) avaliar(G.pos.lat, G.pos.lng, G.pos.acc); }, 30000);
  function avaliar(lat, lng, accuracy) {
    const h = new Date().getHours();
    if (h < S.cfg.hora_inicio || h >= S.cfg.hora_fim) { G.status = "pausa"; G.msg = "fora do horário de trabalho"; return pintarGps(); }
    if (accuracy > 150) { G.status = "on"; G.msg = `sinal fraco (±${Math.round(accuracy)} m)`; return pintarGps(); }
    const b = lojaProxima(lat, lng);
    const folga = Math.min(accuracy, 50);
    if (b && b.d <= b.raio + folga) {
      if (G.loja !== b.codcli) { G.loja = b.codcli; G.desde = Date.now(); }
      const tempo = (Date.now() - G.desde) / 1000;
      G.status = "on";
      G.msg = tempo >= minPerm() ? `✔ visita registrada em ${nomeCli(b.codcli)}` : `em ${nomeCli(b.codcli)} há ${Math.floor(tempo / 60)} min`;
      if (tempo >= minPerm() && Date.now() - G.ultimoEnvio >= 60000) {
        G.ultimoEnvio = Date.now();
        const p = { p_codcli: b.codcli, p_inicio: new Date(G.desde).toISOString(), p_fim: new Date().toISOString(), p_lat: lat, p_lng: lng, p_precisao: Math.round(accuracy), p_distancia: Math.round(b.d) };
        enviarPresenca(p).then((ok) => {
          if (!ok) return;
          const d = hoje(), ex = S.presencas.find((x) => x.codcli === b.codcli && x.data === d && x.user_id === P.id);
          if (ex) { ex.fim = p.p_fim; ex.duracao_seg = Math.max(ex.duracao_seg, Math.round(tempo)); }
          else S.presencas.push({ codcli: b.codcli, cod_vendedor: SUP ? null : P.cod_vendedor, cod_supervisor: P.cod_supervisor, user_id: P.id, data: d, inicio: p.p_inicio, fim: p.p_fim, duracao_seg: Math.round(tempo), distancia_m: p.p_distancia });
          if (["inicio", "roteiro", "desempenho"].includes(S.rota)) render();
        });
      }
    } else if (!b || b.d > b.raio + folga + 40) {
      G.loja = null; G.desde = null; G.status = "on";
      G.msg = b ? `loja mais próxima: ${nomeCli(b.codcli)} a ${b.d > 1000 ? (b.d / 1000).toFixed(1) + " km" : Math.round(b.d) + " m"}` : "nenhuma loja com localização";
    }
    pintarGps();
  }
  function onErr(e) { G.status = "err"; G.msg = e.code === 1 ? "localização bloqueada — permita nas configurações" : "sem sinal de GPS"; pintarGps(); }
  const CAP = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  function iniciarGps() {
    if (G.watch != null) return;
    // App Android instalado: localização em segundo plano (continua com a tela desligada)
    const BG = CAP && window.Capacitor.Plugins.BackgroundGeolocation;
    if (BG) {
      G.watch = "cap";
      BG.addWatcher({ backgroundTitle: "Mix Campo", backgroundMessage: "Registrando suas visitas às lojas", requestPermissions: true, stale: false, distanceFilter: 15 },
        (loc, err) => {
          if (err) { if (err.code === "NOT_AUTHORIZED") { G.status = "err"; G.msg = "permita a localização \"o tempo todo\" nas configurações"; if (confirm("Para registrar as visitas com a tela desligada, permita a localização o tempo todo. Abrir configurações?")) BG.openSettings(); } else onErr({}); pintarGps(); return; }
          onPos({ coords: { latitude: loc.latitude, longitude: loc.longitude, accuracy: loc.accuracy } });
        }).then((id) => { G.capId = id; });
      LS.set("mc.gps", true); G.status = "on"; G.msg = "procurando sinal…"; pintarGps();
      return;
    }
    if (!("geolocation" in navigator)) { G.status = "err"; G.msg = "aparelho sem GPS"; return; }
    G.watch = navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy: true, maximumAge: 20000, timeout: 60000 });
    LS.set("mc.gps", true); G.status = "on"; G.msg = "procurando sinal…"; pintarGps();
  }
  function pintarGps() {
    const e = el("gpsLinha"); if (!e) return;
    e.innerHTML = `<span class="pt ${G.status === "on" ? "on" : G.status === "err" ? "err" : ""}"></span> ${G.status === "off" ? "Presença automática desligada" : esc(G.msg)}`;
  }

  // ------------------------------------------------------------------ push
  const b64 = (s) => { const p = "=".repeat((4 - s.length % 4) % 4); const r = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(r, (c) => c.charCodeAt(0)); };
  async function ativarPush() {
    if (CAP && window.Capacitor.Plugins.LocalNotifications) {
      const r = await window.Capacitor.Plugins.LocalNotifications.requestPermissions().catch(() => ({}));
      LS.set("mc.push", r.display === "granted"); toast(r.display === "granted" ? "Notificações ativadas." : "Permissão negada.", r.display === "granted" ? "ok" : "err"); return;
    }
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) throw new Error("Este aparelho não aceita notificações pelo navegador. Instale o app (Adicionar à tela inicial).");
      if (!S.cfg.vapid_public) throw new Error("O agente ainda não publicou a chave de notificações. Tente mais tarde.");
      const perm = await Notification.requestPermission();
      if (perm !== "granted") throw new Error("Permissão de notificação negada.");
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(S.cfg.vapid_public) });
      const j = sub.toJSON();
      const { error } = await sb.from("push_subs").upsert({ endpoint: j.endpoint, user_id: P.id, p256dh: j.keys.p256dh, auth: j.keys.auth, plataforma: navigator.userAgent.slice(0, 120) });
      if (error) throw error;
      LS.set("mc.push", true); toast("Notificações ativadas neste aparelho.");
    } catch (e) { toast(e.message, "err"); }
  }

  // ------------------------------------------------------------------ casco
  // Telas completas do site, abertas dentro do app (menu lateral no computador, "Mais" no celular)
  const PAGINAS = [
    ["index.html", "🧾", "Consulta mix", "Mix de produtos por cliente, sugestão de pedido e metas"],
    ["clientes.html", "🏪", "Clientes", "Carteira com venda dos últimos meses"],
    ["roteiro.html?tipo=vendedor", "🧭", "Roteiro vendedor", "Visitas planejadas por vendedor"],
    ["roteiro.html", "🗂️", "Roteiro promotor", "Lojas e frequência do promotor"],
    ["metas.html", "📈", "Metas", "Meta do mês por cliente e por vendedor"],
    ["ponto.html", "⏱️", PERM("ponto") ? "Controle de ponto" : "Meu ponto", PERM("ponto") ? "Batidas do dia, quem não bateu, hora extra e horas negativas" : "Suas batidas de ponto, dia a dia"]
  ];
  const nomePagina = (pg) => (PAGINAS.find((x) => x[0] === pg) || (pg.startsWith("admin.html") ? [0, "⚙️", "Administração"] : pg.startsWith("ponto.html") ? [0, "⏱️", "Controle de ponto"] : [0, "📄", pg]))[2];
  const ROTAS_CAMPO = [
    ["inicio", "🏠", "Início"], ["roteiro", "🗺️", "Roteiro do dia"], ["promotor", "📸", "Promotor"], ["entregas", "🚚", "Entregas"],
    ["desempenho", "📊", "Desempenho"], ["comparativo", "📈", "Comparativo do mês"], ["historico", "🗓️", "Histórico mês a mês"], ["fila", "📞", "Clientes para contatar"], ["oportunidades", "💡", "Oportunidades"]
  ];
  function lateral() {
    const on = (r) => S.rota === r ? "on" : "";
    const link = (href, i, n, cls = "", extra = "") => `<a href="${href}" class="${cls}" ${extra}><span class="i">${i}</span><span>${n}</span></a>`;
    const nl = pendencias();
    const canhotos = (PERM("canhotos") ? link("#canhotos", "📄", "Canhotos de entrega", on("canhotos")) : "")
      + (PERM("monitor_entregas") ? link("#motoristas", "🚛", "Monitor de entregas", on("motoristas")) : "")
      + (COB ? link("#cobranca", "💳", "Cobrança e inadimplência", on("cobranca")) : "");
    const pontoFin = PERM("ponto") ? link("#pg/ponto.html", "⏱️", "Controle de ponto", S.rota.startsWith("pg/ponto.html") ? "on" : "") : "";
    if (FIN) return `<aside class="side">
      <div class="side-top"><div class="mark">M</div><div><b>${esc(Mix.cfg.EMPRESA || "Mix Clientes")}</b><small>Financeiro</small></div></div>
      <div class="grp">Financeiro</div>
      ${(canhotos + pontoFin) || `<div class="muted" style="font-size:13px;padding:8px 10px">Nenhuma rotina liberada para o seu usuário.</div>`}
      <div class="side-fim">
        <a href="#" id="sSenha"><span class="i">🔑</span><span>Trocar senha</span></a>
        <a href="#" id="sSair"><span class="i">↩</span><span>Sair</span></a>
      </div>
    </aside>`;
    return `<aside class="side">
      <div class="side-top"><div class="mark">M</div><div><b>${esc(Mix.cfg.EMPRESA || "Mix Clientes")}</b><small>App de campo</small></div></div>
      <div class="grp">No campo</div>
      ${ROTAS_CAMPO.map(([r, i, n]) => link("#" + r, i, n + (r === "entregas" && contEntregasProblema() ? ` <em>${contEntregasProblema()}</em>` : ""), on(r))).join("")}
      ${SUP ? link("#equipe", "👥", "Equipe", on("equipe")) : ""}
      ${link("#avisos", "🔔", "Avisos" + (nl ? ` <em>${nl}</em>` : ""), on("avisos"))}
      <div class="grp">Consultas e relatórios</div>
      ${PAGINAS.map(([pg, i, n]) => link("#pg/" + pg, i, n, on("pg/" + pg))).join("")}
      ${canhotos}
      ${P.role === "admin" ? `<div class="grp">Gestão</div>${link("#pg/admin.html", "⚙️", "Administração", S.rota.startsWith("pg/admin.html") ? "on" : "")}` : ""}
      <div class="side-fim">
        ${link("baixar.html", "📲", "Baixar app Android", "", 'target="_blank" rel="noopener"')}
        <a href="#" id="sSenha"><span class="i">🔑</span><span>Trocar senha</span></a>
        <a href="#" id="sSair"><span class="i">↩</span><span>Sair</span></a>
      </div>
    </aside>`;
  }

  const ROTAS = [
    ["inicio", "🏠", "Início"], ["roteiro", "🗺️", "Roteiro"], ["promotor", "📸", "Promotor"], ["entregas", "🚚", "Entregas"], ["mais", "☰", "Mais"]
  ];
  function casco() {
    const naoLidas = pendencias();
    const vs = vendedores();
    const PG = S.rota.startsWith("pg/");
    document.body.classList.toggle("modo-pg", PG);
    root.innerHTML = `${lateral()}
      <header class="ap-top">
        <div class="l1">
          <div class="mark">M</div>
          <div class="who"><b>${esc(P.nome)}</b><small>${esc(Mix.ROLE_LABEL[P.role] || P.role)} · ${new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit" })}</small></div>
          <button class="ic" id="btAvisos" title="Avisos, lembretes e mensagens">🔔${naoLidas ? `<span class="dot">${naoLidas}</span>` : ""}</button>
          <button class="ic" id="btAtual" title="Atualizar">⟳</button>
        </div>
        ${SUP && !FIN && !PG ? `<select id="selVend"><option value="">Toda a equipe (${vs.length} vendedores)</option>${vs.map(([c, n]) => `<option value="${c}" ${String(S.sel) === String(c) ? "selected" : ""}>${esc(n)} (${c})</option>`).join("")}</select>` : ""}
        <div class="ap-gps" id="gpsLinha"${FIN ? ' style="display:none"' : ""}></div>
        ${faixaDados()}
      </header>
      <main class="ap-main" id="tela"></main>
      <nav class="navb">${(FIN ? [...(PERM("canhotos") ? [["canhotos", "📄", "Canhotos"]] : []), ...(PERM("monitor_entregas") ? [["motoristas", "🚛", "Entregas"]] : []), ...(PERM("cobranca") ? [["cobranca", "💳", "Cobrança"]] : []), ...(PERM("ponto") ? [["pg/ponto.html", "⏱️", "Ponto"]] : []), ["mais", "☰", "Mais"]] : ROTAS).map(([id, i, n]) => `<a href="#${id}" data-r="${id}" class="${S.rota === id || (id.startsWith("pg/") && S.rota.startsWith(id)) || (id === "mais" && !(FIN && S.rota.startsWith("pg/ponto.html")) && (["desempenho", "comparativo", "fila", "oportunidades", "equipe", "avisos", ...(FIN ? [] : ["canhotos", "motoristas", "cobranca"])].includes(S.rota) || PG)) ? "on" : ""}"><span class="i">${i}</span>${n}${id === "entregas" && contEntregasProblema() ? `<span class="n">${contEntregasProblema()}</span>` : ""}</a>`).join("")}</nav>`;
    el("btAvisos").onclick = () => ir("avisos");
    el("sSair").onclick = (e) => { e.preventDefault(); try { localStorage.removeItem("mc2.perfil"); } catch (_) {} D.apagarTudo().then(() => Mix.logout(), () => Mix.logout()); };
    el("sSenha").onclick = (e) => { e.preventDefault(); Mix.trocarSenha(); };
    el("btAtual").onclick = async () => { el("btAtual").textContent = "…"; await carregar({ forcar: true }); casco(); render(); };
    el("selVend")?.addEventListener("change", (e) => { S.sel = e.target.value; LS.set("mc.sel", S.sel); render(); });
    pintarGps();
  }
  // Linha de situação dos dados: sem conexão, base do Winthor parada, ou só a hora da última base.
  function faixaDados() {
    const quando = (ms) => { const d = new Date(ms); const h = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }); return C.isoLocal(d) === hoje() ? `hoje às ${h}` : `${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} às ${h}`; };
    const ts = [S.metas.clientes, S.metas.roteiro_vendedor, S.metas.roteiro, S.metas.mix].filter(Boolean).map((x) => +new Date(x)).filter((x) => !isNaN(x));
    const base = ts.length ? Math.max(...ts) : 0;
    if (S.offline) return `<div class="ap-faixa alerta">Sem conexão — mostrando os dados salvos ${S.carregadoEm ? quando(+S.carregadoEm) : ""}.</div>`;
    if (base && Date.now() - base > 26 * 3600e3) return `<div class="ap-faixa alerta">Base do Winthor sem atualizar desde ${quando(base)}. Avise o administrador.</div>`;
    return base ? `<div class="ap-faixa">Base do Winthor: ${quando(base)} · v2</div>` : `<div class="ap-faixa">v2</div>`;
  }
  const contEntregasProblema = () => S.entregas.filter((e) => doEscopo(e) && e.data_ref === hoje() && ["nao_entregue", "ocorrencia", "devolvida"].includes(e.status)).length;
  function ir(r) { if (location.hash !== "#" + r) location.hash = r; else { S.rota = r; casco(); render(); } }
  window.addEventListener("hashchange", () => {
    const nova = rotaOk(decodeURIComponent(location.hash.replace("#", "")));
    // mesma tela do site já aberta: não recarrega o iframe
    if (nova === S.rota && nova.startsWith("pg/")) return;
    S.rota = nova; fecharFolha(); casco(); render(); window.scrollTo(0, 0);
  });

  // ------------------------------------------------------------------ TELAS DO SITE DENTRO DO APP
  function telaPagina(t, pg) {
    const base = pg.split("?")[0];
    if (base === "admin.html" && P.role !== "admin") { t.innerHTML = `<div class="vazio">Disponível só para o administrador.</div>`; return; }
    const src = pg + (pg.includes("?") ? "&" : "?") + "embed=1";
    const solo = pg + (pg.includes("?") ? "&" : "?") + "solo=1";
    t.innerHTML = `<div class="pg-bar"><b>${esc(nomePagina(pg))}</b><a href="${esc(solo)}" target="_blank" rel="noopener">abrir em tela cheia ↗</a></div>
      <iframe class="pg-frame" id="pgFrame" src="${esc(src)}" title="${esc(nomePagina(pg))}"></iframe>`;
    const f = el("pgFrame");
    const ajustar = () => { const top = f.getBoundingClientRect().top; const nav = document.querySelector(".navb"); const nb = nav && getComputedStyle(nav).display !== "none" ? nav.offsetHeight : 0; f.style.height = Math.max(420, window.innerHeight - top - nb - 8) + "px"; };
    ajustar(); window.onresize = ajustar;
  }

  function render() {
    const t = el("tela"); if (!t) return;
    if (S.erroCarga) { t.innerHTML = `<div class="msg err">${esc(S.erroCarga)}</div>`; return; }
    if (S.rota.startsWith("pg/")) return telaPagina(t, S.rota.slice(3));
    const f = { inicio: telaInicio, roteiro: telaRoteiro, promotor: telaPromotor, entregas: telaEntregas, mais: telaMais, desempenho: telaDesempenho, comparativo: telaComparativo, fila: telaFila, canhotos: telaCanhotos, motoristas: telaMotoristas, cobranca: telaCobranca, historico: telaHistorico, oportunidades: telaOportunidades, equipe: telaEquipe, avisos: telaAvisos }[S.rota] || (FIN ? (FIN_INI === "motoristas" ? telaMotoristas : FIN_INI === "cobranca" ? telaCobranca : telaCanhotos) : telaInicio);
    f(t);
  }

  // ------------------------------------------------------------------ INÍCIO
  function telaInicio(t) {
    const d = hoje(), r = resumoDia(d), m = metaDe(cods());
    const metaVis = S.cfg.meta_visitas_dia || r.visitasPlanejadas;
    const novos = S.notifs.filter((n) => !n.lida_em).slice(0, 3);
    const pendentes = S.rotVend.filter((x) => doEscopo(x) && C.visitaEm(x, d) && !visitouPres(x.codcli, d)).sort((a, b) => (a.sequencia_visita ?? 999) - (b.sequencia_visita ?? 999));
    const alertasEstoque = alertasDeEstoque().length;
    const semGps = !LS.get("mc.gps", false) && !SUP;
    const lemb = lembretes();
    t.innerHTML = `
      ${lemb.length ? `<div class="banner" data-go="fila"><span>⏰</span><div><b>${lemb.length} lembrete(s) para hoje</b><small>${esc(lemb.slice(0, 3).map((k) => k.cliente || nomeCli(k.codcli)).join(" · "))}${lemb.length > 3 ? " …" : ""}</small></div></div>` : ""}
      ${S.cfg.telegram_bot && !X.semTabelas && !tgLigado() ? `<div class="banner" data-go="avisos"><span>📲</span><div><b>Receba os avisos no Telegram</b><small>Agenda do dia, lembretes e entregas no seu celular. Toque para conectar.</small></div></div>` : ""}
      ${semGps ? `<div class="aviso-gps"><b>Ative a presença automática.</b> O app registra a visita sozinho quando você fica ${S.cfg.permanencia_min} min na loja — sem check-in.<br><button class="btn sm" id="btGps">Ativar localização</button></div>` : ""}
      ${novos.map((n) => `<div class="banner" data-n="${n.id}"><span>🔔</span><div><b>${esc(n.titulo)}</b><small>${esc((n.corpo || "").split("\n")[0])} · ${hm(n.criado_em)}</small></div></div>`).join("")}
      <div class="tiles">
        <div class="tile" data-go="roteiro"><div class="l">🗺️ Visitas hoje</div><div class="v">${r.visitadasPlanejadas}<small> / ${r.visitasPlanejadas}</small></div>${barra(r.visitasPlanejadas ? r.visitadasPlanejadas / r.visitasPlanejadas : 0)}<div class="s">${r.visitadasTotal - r.visitadasPlanejadas > 0 ? `+${r.visitadasTotal - r.visitadasPlanejadas} fora do roteiro · ` : ""}presenciais</div></div>
        <div class="tile" data-go="entregas"><div class="l">🚚 Entregas a caminho</div><div class="v">${r.entregas.emRota}</div><div class="s">${r.entregas.entregues} entregues${r.entregas.problema ? ` · <b style="color:var(--bad)">${r.entregas.problema} ocorrência(s)</b>` : ""}</div></div>
        <div class="tile" data-go="promotor"><div class="l">📸 Promotor na rota</div><div class="v">${r.promotor.feitas}<small> / ${r.promotor.rota}</small></div>${barra(r.promotor.rota ? r.promotor.feitas / r.promotor.rota : 0)}<div class="s">lojas atendidas hoje</div></div>
        <div class="tile" data-go="desempenho"><div class="l">🎯 Meta de visitas</div><div class="v">${r.visitadasTotal}<small> / ${metaVis}</small></div>${barra(metaVis ? r.visitadasTotal / metaVis : 0)}<div class="s">${r.positivadosDia} positivadas hoje</div></div>
        <div class="tile wide" data-go="desempenho"><div class="l">💰 Faturamento de hoje</div><div class="v">${brl(r.realDia)}<small> / ${brl(r.metaDia)}</small></div>${barra(r.pctDia, C.fracaoDia())}<div class="s">${r.pedidosDia} pedidos · a marca na barra é onde você deveria estar a esta hora</div></div>
        <div class="tile wide" data-go="desempenho"><div class="l">📅 Mês</div><div class="v">${pct(r.pctMes)}<small> · ${brl(r.realMes)} de ${brl(r.metaMes)}</small></div>${barra(r.pctMes, r.dias.total ? (r.dias.antes + C.fracaoDia()) / r.dias.total : null)}
          <div class="s">GAP ${brl(r.gap)} · projeção ${brl(r.projecao)} (${pct(r.pctProj)}) · ${r.dias.restantes} dias úteis restantes${m.origem === "calculada" ? " · meta calculada (ano passado + " + ((Mix.cfg.METAS && Mix.cfg.METAS.valor) ?? 15) + "%)" : ""}</div></div>
      </div>
      ${alertasEstoque ? `<div class="banner" data-go="oportunidades" style="background:var(--bad-soft);border-color:#f5c2bd;color:var(--bad)"><span>⚠️</span><div><b>${alertasEstoque} alerta(s) de estoque baixo nas lojas</b><small>Veja em Oportunidades</small></div></div>` : ""}
      <div class="ap-h">Próximas visitas do roteiro <a href="#roteiro">ver tudo</a></div>
      <div class="lst">${pendentes.slice(0, 6).map((x) => itemLoja(x.codcli, d, x)).join("") || `<div class="vazio">${r.visitasPlanejadas ? "🎉 Todas as visitas do roteiro de hoje feitas!" : "Nenhuma visita no roteiro de hoje."}</div>`}</div>
      <div class="ap-h">Atualizado ${S.carregadoEm ? hm(S.carregadoEm) : "—"}</div>`;
    el("btGps")?.addEventListener("click", iniciarGps);
    ligarCliques(t);
  }

  function itemLoja(codcli, dia, rot) {
    const c = S.cli.get(codcli) || {};
    const pres = visitouPres(codcli, dia);
    const ped = pedidosDe(codcli, dia);
    const pv = S.promVisitas.find((v) => v.codcli === codcli && v.data === dia);
    const st = pres ? (ped.length ? ["ok", "💰"] : ["ok", "✔"]) : ped.length ? ["info", "💰"] : ["", String(rot?.sequencia_visita ?? "•")];
    return `<div class="it" data-cli="${codcli}">
      <div class="st ${st[0]}">${st[1]}</div>
      <div class="bd"><div class="t">${esc(c.fantasia || c.cliente || rot?.fantasia || "Cliente " + codcli)}</div>
        <div class="d">${esc([c.bairro, c.cidade].filter(Boolean).join(" · "))}${rot?.horario_visita ? " · " + esc(rot.horario_visita) : ""}${SUP && c.vendedor ? " · " + esc(c.vendedor) : ""}</div>
        <div class="d">${pres ? `presencial ${hm(pres.inicio)}–${hm(pres.fim)} (${dur(pres.duracao_seg)})` : "não visitado"}${ped.length ? ` · pedido ${brl(ped.reduce((s, p) => s + +p.valor, 0))}` : ""}${pv ? ` · promotor: ${rotPromStatus(pv.status)}` : ""}${!S.geo.has(codcli) ? ` · <span style="color:var(--warn)">sem localização</span>` : ""}</div>
      </div>
      <div class="rt">›</div></div>`;
  }
  const rotPromStatus = (s) => ({ pendente: "pendente", em_andamento: "na loja agora", concluida: "concluída ✔", nao_realizada: "não realizada", justificada: "justificada" }[s] || s);

  function ligarCliques(t) {
    t.querySelectorAll("[data-go]").forEach((x) => x.onclick = () => ir(x.dataset.go));
    t.querySelectorAll("[data-cli]").forEach((x) => x.onclick = () => abrirLoja(+x.dataset.cli));
    t.querySelectorAll("[data-n]").forEach((x) => x.onclick = () => abrirAviso(+x.dataset.n));
    t.querySelectorAll("[data-prom]").forEach((x) => x.onclick = (e) => { e.stopPropagation(); abrirPromotor(x.dataset.prom, x.dataset.o); });
  }

  // ------------------------------------------------------------------ ROTEIRO DO VENDEDOR
  function telaRoteiro(t) {
    const d = S.rotDia || hoje();
    const lst = S.rotVend.filter((x) => doEscopo(x) && C.visitaEm(x, d)).sort((a, b) => String(a.vendedor || "").localeCompare(String(b.vendedor || "")) || (a.sequencia_visita ?? 999) - (b.sequencia_visita ?? 999));
    const feitas = lst.filter((x) => visitouPres(x.codcli, d)).length;
    const plan = new Set(lst.map((x) => x.codcli));
    const fora = [...new Set(S.presencas.filter((p) => p.data === d && p.cod_vendedor != null && doEscopo(p) && p.duracao_seg >= minPerm() && !plan.has(p.codcli)).map((p) => p.codcli))];
    const dias = [-1, 0, 1, 2].map((n) => C.addDias(hoje(), n));
    t.innerHTML = `
      <div class="chips">${dias.map((x, i) => `<span class="chip ${x === d ? "on" : ""}" data-dia="${x}">${["Ontem", "Hoje", "Amanhã", "Depois"][i]} ${fmtDate(x).slice(0, 5)}</span>`).join("")}</div>
      <div class="tiles"><div class="tile"><div class="l">Visitas do roteiro</div><div class="v">${feitas}<small> / ${lst.length}</small></div>${barra(lst.length ? feitas / lst.length : 0)}</div>
        <div class="tile"><div class="l">Positivadas</div><div class="v">${lst.filter((x) => pedidosDe(x.codcli, d).length).length}<small> / ${lst.length}</small></div><div class="s">+${fora.length} visitas fora do roteiro</div></div></div>
      <div class="ap-h">Roteiro do vendedor</div>
      <div class="lst">${lst.map((x) => itemLoja(x.codcli, d, x)).join("") || `<div class="vazio">Sem visitas no roteiro deste dia.</div>`}</div>
      ${fora.length ? `<div class="ap-h">Visitas presenciais fora do roteiro</div><div class="lst">${fora.map((c) => itemLoja(c, d)).join("")}</div>` : ""}`;
    t.querySelectorAll("[data-dia]").forEach((x) => x.onclick = () => { S.rotDia = x.dataset.dia; render(); });
    ligarCliques(t);
  }

  // ------------------------------------------------------------------ ROTEIRO DO PROMOTOR
  function telaPromotor(t) {
    const d = S.promDia;
    const plan = S.rotProm.filter((x) => doEscopo(x) && C.visitaEm(x, d));
    const vis = S.promVisitas.filter((v) => doEscopo(v) && v.data === d);
    const porCli = new Map();
    plan.forEach((x) => porCli.set(x.codcli, { codcli: x.codcli, promotor: x.promotor, seq: x.sequencia_visita, hora: x.horario_visita, v: null }));
    vis.forEach((v) => { const o = porCli.get(v.codcli) || { codcli: v.codcli, promotor: v.promotor, seq: 999 }; o.v = v; o.promotor = v.promotor || o.promotor; porCli.set(v.codcli, o); });
    const itens = [...porCli.values()].sort((a, b) => (a.v?.checkin || "~").localeCompare(b.v?.checkin || "~") || (a.seq ?? 999) - (b.seq ?? 999));
    const feitas = itens.filter((i) => i.v?.status === "concluida").length;
    const eventos = [];
    vis.forEach((v) => {
      if (v.checkin) eventos.push({ t: v.checkin, cls: "", txt: `${esc(v.promotor || "Promotor")} chegou em <b>${esc(nomeCli(v.codcli))}</b>` });
      if (v.checkout) eventos.push({ t: v.checkout, cls: v.status === "concluida" ? "ok" : "warn", txt: `${esc(v.promotor || "Promotor")} ${v.status === "concluida" ? "concluiu" : "saiu de"} <b>${esc(nomeCli(v.codcli))}</b>${(v.fotos || []).length ? ` · ${(v.fotos || []).length} fotos` : ""}` });
      if (v.status === "nao_realizada" || v.status === "justificada") eventos.push({ t: v.atualizado_em, cls: "bad", txt: `Visita em <b>${esc(nomeCli(v.codcli))}</b> não realizada${v.justificativa ? ": " + esc(v.justificativa) : ""}` });
    });
    eventos.sort((a, b) => String(b.t).localeCompare(String(a.t)));
    const semIntegracao = !S.promVisitas.length;
    const dias = [-1, 0, 1].map((n) => C.addDias(hoje(), n));
    t.innerHTML = `
      <div class="chips">${dias.map((x, i) => `<span class="chip ${x === d ? "on" : ""}" data-dia="${x}">${["Ontem", "Hoje", "Amanhã"][i]} ${fmtDate(x).slice(0, 5)}</span>`).join("")}</div>
      <div class="tiles"><div class="tile"><div class="l">Lojas feitas</div><div class="v">${feitas}<small> / ${itens.length}</small></div>${barra(itens.length ? feitas / itens.length : 0)}</div>
        <div class="tile"><div class="l">Na loja agora</div><div class="v">${itens.filter((i) => i.v?.status === "em_andamento").length}</div><div class="s">${new Set(itens.map((i) => i.promotor).filter(Boolean)).size} promotores</div></div></div>
      ${semIntegracao ? `<div class="aviso-gps" style="margin-top:10px">Mostrando o <b>roteiro planejado</b>. O status em tempo real, as fotos e a contagem aparecem quando a integração com o <b>Promotor na Rede</b> estiver ligada.</div>` : ""}
      ${eventos.length ? `<div class="ap-h">Histórico do dia</div><div class="card card-pad"><div class="tl">${eventos.slice(0, 15).map((e) => `<div class="ev ${e.cls}"><div class="h">${hm(e.t)}</div>${e.txt}</div>`).join("")}</div></div>` : ""}
      <div class="ap-h">Lojas do promotor</div>
      <div class="lst">${itens.map((i) => {
        const v = i.v, s = v?.status || "pendente";
        const st = s === "concluida" ? ["ok", "✔"] : s === "em_andamento" ? ["info", "⏳"] : ["nao_realizada", "justificada"].includes(s) ? ["bad", "✖"] : ["", "•"];
        const nf = (v?.fotos || []).length + (v?.link_fotos ? 1 : 0), nc = (v?.contagem || []).length;
        return `<div class="it" data-cli="${i.codcli}"><div class="st ${st[0]}">${st[1]}</div><div class="bd">
          <div class="t">${esc(nomeCli(i.codcli))}</div>
          <div class="d">${esc(i.promotor || "—")} · ${rotPromStatus(s)}${v?.checkin ? ` · ${hm(v.checkin)}${v.checkout ? "–" + hm(v.checkout) : ""}` : i.hora ? " · previsto " + esc(i.hora) : ""}</div>
          ${v && (nf || nc) ? `<div class="acts">${nf ? `<span class="chip" data-prom="${esc(v.chave)}" data-o="fotos">📷 Fotos (${(v.fotos || []).length || "link"})</span>` : ""}${nc ? `<span class="chip" data-prom="${esc(v.chave)}" data-o="contagem">📦 Contagem (${nc})</span>` : ""}</div>` : ""}
        </div><div class="rt">›</div></div>`;
      }).join("") || `<div class="vazio">Nenhuma visita de promotor nas suas lojas neste dia.</div>`}</div>`;
    t.querySelectorAll("[data-dia]").forEach((x) => x.onclick = () => { S.promDia = x.dataset.dia; render(); });
    ligarCliques(t);
  }

  const FOTO_TIPO = { fachada: "fachada", ponto_extra: "ponto extra", promocao: "promoção", secao_antes: "seção (antes)", secao_depois: "seção (depois)" };
  function abrirPromotor(chave, o) {
    const v = S.promVisitas.find((x) => x.chave === chave); if (!v) return;
    const fotos = v.fotos || [];
    folha(`<h3>${esc(nomeCli(v.codcli))}</h3><div class="muted">${esc(v.promotor || "")} · ${fmtDate(v.data)} · ${hm(v.checkin)}–${hm(v.checkout)}</div>
      ${o !== "contagem" ? `${v.link_fotos ? `<p><a class="btn sm" href="${esc(v.link_fotos)}" target="_blank" rel="noopener">Abrir fotos no Promotor na Rede ↗</a></p>` : ""}
        <div class="fotos">${fotos.map((f) => `<a href="${esc(f.url || f)}" target="_blank" rel="noopener" title="${esc(f.legenda || FOTO_TIPO[f.tipo] || "")}"><img loading="lazy" src="${esc(f.url || f)}" alt=""></a>`).join("")}</div>
        ${fotos.length ? `<p class="muted" style="font-size:12px">${[...new Set(fotos.map((f) => FOTO_TIPO[f.tipo] || f.tipo).filter(Boolean))].join(" · ")}</p>` : ""}` : ""}
      ${(v.contagem || []).length ? `<h3 style="margin-top:14px">Contagem</h3>${tabelaContagem(v)}` : ""}
      ${v.obs ? `<p class="muted">${esc(v.obs)}</p>` : ""}`);
  }
  function tabelaContagem(v) {
    const med = mediaPedido(v.codcli);
    return `<table class="mini"><thead><tr><th>Produto</th><th class="n">Qtd</th><th class="n">Pedido médio</th><th></th></tr></thead><tbody>${(v.contagem || []).map((i) => {
      const m = med.get(Number(i.codprod)); const q = +i.qtd || 0;
      const b = i.ruptura || q <= 0 ? `<span class="badge bad">ruptura</span>` : m && q < m * 0.3 ? `<span class="badge warn">baixo</span>` : "";
      return `<tr><td>${esc(i.descricao || i.codprod)}</td><td class="n">${fmtInt.format(q)}</td><td class="n">${m ? fmtInt.format(m) : "—"}</td><td>${b}</td></tr>`;
    }).join("")}</tbody></table>`;
  }

  // ------------------------------------------------------------------ ENTREGAS (Fusion)
  const ENT = { em_rota: ["info", "🚚", "Em rota"], entregue: ["ok", "✔", "Entregue"], nao_entregue: ["bad", "✖", "Não entregue"], ocorrencia: ["warn", "⚠", "Ocorrência"], devolvida: ["bad", "↩", "Devolvida"], pendente: ["", "•", "Aguardando saída"] };
  function telaEntregas(t) {
    const desde = C.addDias(hoje(), -(S.entDias - 1));
    const base = S.entregas.filter((e) => doEscopo(e) && e.data_ref >= desde);
    const lst = base.filter((e) => S.entFiltro === "todos" || (S.entFiltro === "problema" ? ["nao_entregue", "ocorrencia", "devolvida"].includes(e.status) : e.status === S.entFiltro))
      .sort((a, b) => String(b.atualizado_em).localeCompare(String(a.atualizado_em)));
    const n = (s) => base.filter((e) => s === "problema" ? ["nao_entregue", "ocorrencia", "devolvida"].includes(e.status) : e.status === s).length;
    t.innerHTML = `
      <div class="chips">${[[1, "Hoje"], [3, "3 dias"], [7, "7 dias"]].map(([v, l]) => `<span class="chip ${S.entDias === v ? "on" : ""}" data-d="${v}">${l}</span>`).join("")}</div>
      <div class="tiles">
        <div class="tile" data-f="em_rota"><div class="l">🚚 Em rota</div><div class="v">${n("em_rota")}</div></div>
        <div class="tile" data-f="entregue"><div class="l">✔ Entregues</div><div class="v">${n("entregue")}</div></div>
        <div class="tile" data-f="problema"><div class="l">⚠ Não entregues / ocorrência</div><div class="v" style="color:${n("problema") ? "var(--bad)" : "inherit"}">${n("problema")}</div></div>
        <div class="tile" data-f="pendente"><div class="l">• Aguardando saída</div><div class="v">${n("pendente")}</div></div>
      </div>
      <div class="chips" style="margin-top:10px">${[["todos", "Todas"], ["em_rota", "Em rota"], ["entregue", "Entregues"], ["problema", "Com problema"], ["pendente", "Aguardando"]].map(([v, l]) => `<span class="chip ${S.entFiltro === v ? "on" : ""}" data-f="${v}">${l}</span>`).join("")}</div>
      <div class="lst">${lst.map((e) => { const s = ENT[e.status] || ENT.pendente; return `<div class="it" data-cli="${e.codcli}"><div class="st ${s[0]}">${s[1]}</div><div class="bd">
          <div class="t">${esc(e.cliente || nomeCli(e.codcli))}</div>
          <div class="d">${s[2]}${e.numped ? " · pedido " + e.numped : ""}${e.numnota ? " · NF " + e.numnota : ""}${e.valor ? " · " + brl(e.valor) : ""}</div>
          <div class="d">${e.entregue_em ? "entregue " + hm(e.entregue_em) : e.saida_em ? "saiu " + hm(e.saida_em) : ""}${e.previsao && e.status === "em_rota" ? " · previsão " + hm(e.previsao) : ""}${e.motorista ? " · " + esc(e.motorista) : ""}${e.veiculo ? " · " + esc(e.veiculo) : ""}</div>
          ${e.ocorrencia ? `<div class="d" style="color:var(--bad)">⚠ ${esc(e.ocorrencia)}</div>` : ""}
          ${e.comprovante || e.canhoto_em ? `<div class="acts">${e.comprovante ? `<a class="chip" href="${esc(e.comprovante)}" target="_blank" rel="noopener">📄 Ver canhoto</a>` : `<span class="chip">📄 Canhoto enviado ${hm(e.canhoto_em)}</span>`}</div>` : ""}
        </div><div class="rt">${hm(e.atualizado_em)}</div></div>`; }).join("") ||
        `<div class="vazio">${S.entregas.length ? "Nenhuma entrega neste filtro." : "As entregas aparecem aqui quando a integração com o <b>Fusion</b> estiver ligada."}</div>`}</div>`;
    t.querySelectorAll("[data-d]").forEach((x) => x.onclick = () => { S.entDias = +x.dataset.d; render(); });
    t.querySelectorAll("[data-f]").forEach((x) => x.onclick = () => { S.entFiltro = S.entFiltro === x.dataset.f && x.classList.contains("tile") ? "todos" : x.dataset.f; render(); });
    t.querySelectorAll("[data-cli]").forEach((x) => x.onclick = () => abrirLoja(+x.dataset.cli));
  }

  // ------------------------------------------------------------------ MAIS
  function telaMais(t) {
    if (FIN) {
      t.innerHTML = `<div class="lst">
        ${PERM("canhotos") ? `<div class="it" data-go="canhotos"><div class="st">📄</div><div class="bd"><div class="t">Canhotos de entrega</div><div class="d">Foto do canhoto pelo número da nota fiscal</div></div><div class="rt">›</div></div>` : ""}
        ${PERM("monitor_entregas") ? `<div class="it" data-go="motoristas"><div class="st">🚛</div><div class="bd"><div class="t">Monitor de entregas</div><div class="d">Desempenho dos motoristas: entregas por dia e por mês, ritmo e canhotos</div></div><div class="rt">›</div></div>` : ""}
        ${PERM("cobranca") ? `<div class="it" data-go="cobranca"><div class="st">💳</div><div class="bd"><div class="t">Cobrança e inadimplência</div><div class="d">Títulos vencidos e a vencer, régua de atraso e alertas</div></div><div class="rt">›</div></div>` : ""}
        ${PERM("ponto") ? `<a class="it" href="#pg/ponto.html"><div class="st">⏱️</div><div class="bd"><div class="t">Controle de ponto</div><div class="d">Batidas do dia, quem não bateu, hora extra e alertas legais</div></div><div class="rt">›</div></a>` : ""}
        <div class="it" id="mSenha"><div class="st">🔑</div><div class="bd"><div class="t">Trocar minha senha</div></div></div>
        <div class="it" id="mSair"><div class="st">↩</div><div class="bd"><div class="t">Sair</div></div></div>
      </div>`;
      ligarCliques(t);
      el("mSair").onclick = () => Mix.logout();
      el("mSenha").onclick = () => Mix.trocarSenha();
      return;
    }
    t.innerHTML = `<div class="lst">
      ${[["desempenho", "📊", "Desempenho", "Visitas presenciais × não visitadas, positivação"], ["historico", "🗓️", "Histórico mês a mês", "Valor, mix e compras de cada cliente, mês a mês, contra o ano anterior"], ["comparativo", "📈", "Comparativo do mês", "Venda do mês x mesmo mês do ano passado, por cliente"], ["fila", "📞", "Clientes para contatar", "Lembretes, clientes em risco e quem ainda não comprou no mês"], ["oportunidades", "💡", "Oportunidades e estoque", "Recompra atrasada e estoque baixo nas lojas"],
         ...(SUP ? [["equipe", "👥", "Equipe", "Ranking de metas, visitas e positivação"]] : []),
         ...(PERM("canhotos") ? [["canhotos", "📄", "Canhotos de entrega", "Foto do canhoto pelo número da nota fiscal"]] : []),
         ...(PERM("monitor_entregas") ? [["motoristas", "🚛", "Monitor de entregas", "Desempenho dos motoristas: entregas por dia e por mês, ritmo e canhotos"]] : []), ["cobranca", "💳", "Cobrança e inadimplência", "Títulos vencidos e a vencer, régua de atraso e alertas"], ["avisos", "🔔", "Avisos", "Resumos e atualizações recebidas"]]
        .map(([r, i, n, d]) => `<div class="it" data-go="${r}"><div class="st">${i}</div><div class="bd"><div class="t">${n}</div><div class="d">${d}</div></div><div class="rt">›</div></div>`).join("")}
      <div class="ap-h" style="margin:14px 12px 6px">Consultas e relatórios</div>
      ${PAGINAS.map(([pg, i, n, d]) => `<a class="it" href="#pg/${pg}"><div class="st">${i}</div><div class="bd"><div class="t">${n}</div><div class="d">${d}</div></div><div class="rt">›</div></a>`).join("")}
      ${P.role === "admin" ? `<a class="it" href="#pg/admin.html"><div class="st">⚙️</div><div class="bd"><div class="t">Administração</div><div class="d">Usuários, integração Winthor e Fusion</div></div><div class="rt">›</div></a>` : ""}
      <div class="ap-h" style="margin:14px 12px 6px">Aparelho</div>
      <div class="it" id="mPush"><div class="st">📲</div><div class="bd"><div class="t">Ativar notificações</div><div class="d">${LS.get("mc.push", false) ? "Ativadas neste aparelho ✔" : "Receba entregas, promotor e resumos do dia"}</div></div></div>
      <div class="it" id="mGps"><div class="st">📍</div><div class="bd"><div class="t">Presença automática</div><div class="d">${G.watch != null ? "Ligada ✔ — deixe o app aberto na rota" : "Desligada — toque para ativar"}</div></div></div>
      <a class="it" href="baixar.html"><div class="st">📲</div><div class="bd"><div class="t">Baixar o app Android</div><div class="d">Link para instalar ou atualizar</div></div><div class="rt">›</div></a>
      <div class="it" id="mSenha"><div class="st">🔑</div><div class="bd"><div class="t">Trocar minha senha</div></div></div>
      <div class="it" id="mSair"><div class="st">↩</div><div class="bd"><div class="t">Sair</div></div></div>
    </div>
    <p class="muted" style="font-size:12px;text-align:center;margin-top:14px">A localização só é usada em horário de trabalho (${S.cfg.hora_inicio}h–${S.cfg.hora_fim}h) para registrar visitas às lojas.</p>`;
    ligarCliques(t);
    el("mPush").onclick = ativarPush;
    el("mGps").onclick = () => { iniciarGps(); render(); };
    el("mSair").onclick = () => Mix.logout();
    el("mSenha").onclick = () => Mix.trocarSenha();
  }

  // ------------------------------------------------------------------ DESEMPENHO
  function periodoDias() {
    const d = hoje();
    if (S.desPeriodo === "hoje") return [d];
    if (S.desPeriodo === "7d") return [...Array(7)].map((_, i) => C.addDias(d, -6 + i));
    const ini = d.slice(0, 8) + "01"; const out = []; for (let x = ini; x <= d; x = C.addDias(x, 1)) out.push(x); return out;
  }
  function donut(a, b, cores) {
    const tot = a + b || 1, r = 34, c = 2 * Math.PI * r, f = a / tot;
    return `<svg width="84" height="84" viewBox="0 0 84 84"><circle cx="42" cy="42" r="${r}" fill="none" stroke="${cores[1]}" stroke-width="12"/>
      <circle cx="42" cy="42" r="${r}" fill="none" stroke="${cores[0]}" stroke-width="12" stroke-dasharray="${c * f} ${c}" transform="rotate(-90 42 42)"/>
      <text x="42" y="47" text-anchor="middle" font-size="16" font-weight="700" fill="currentColor">${Math.round(f * 100)}%</text></svg>`;
  }
  function telaDesempenho(t) {
    const dias = periodoDias();
    let plan = 0, vis = 0, posPlan = 0; const naoVis = [];
    dias.forEach((d) => S.rotVend.filter((x) => doEscopo(x) && C.visitaEm(x, d)).forEach((x) => {
      plan++; const v = visitouPres(x.codcli, d); if (v) vis++; else if (d <= hoje()) naoVis.push({ d, codcli: x.codcli });
      if (pedidosDe(x.codcli, d).length) posPlan++;
    }));
    const presencas = S.presencas.filter((p) => p.cod_vendedor != null && doEscopo(p) && dias.includes(p.data) && p.duracao_seg >= minPerm()).sort((a, b) => String(b.inicio).localeCompare(String(a.inicio)));
    const carteira = S.clientes.filter(doEscopo);
    const posit = new Set(S.pedidos.filter((p) => doEscopo(p) && dias.includes(p.data)).map((p) => p.codcli));
    const cores = ["var(--ok)", "#e6e9ee"];
    t.innerHTML = `
      <div class="chips">${[["hoje", "Hoje"], ["7d", "7 dias"], ["mes", "Mês"]].map(([v, l]) => `<span class="chip ${S.desPeriodo === v ? "on" : ""}" data-p="${v}">${l}</span>`).join("")}</div>
      <div class="card card-pad"><b>Visitas do roteiro</b><div class="donut" style="margin-top:8px">${donut(vis, plan - vis, cores)}
        <div class="legend"><div><i style="background:var(--ok)"></i>Visitadas presencialmente: <b>${vis}</b></div><div><i style="background:#e6e9ee"></i>Não visitadas: <b>${plan - vis}</b></div><div class="muted">${plan} visitas planejadas · ${presencas.length} presenças no total</div></div></div></div>
      <div class="card card-pad" style="margin-top:10px"><b>Positivação da carteira</b><div class="donut" style="margin-top:8px">${donut(posit.size, Math.max(0, carteira.length - posit.size), ["var(--brand)", "#e6e9ee"])}
        <div class="legend"><div><i style="background:var(--brand)"></i>Positivadas: <b>${posit.size}</b></div><div><i style="background:#e6e9ee"></i>Não positivadas: <b>${Math.max(0, carteira.length - posit.size)}</b></div><div class="muted">${carteira.length} clientes na carteira · ${posPlan} positivações em visitas do roteiro</div></div></div></div>
      <div class="ap-h">Lojas visitadas presencialmente</div>
      <div class="lst">${presencas.slice(0, 80).map((p) => { const ped = pedidosDe(p.codcli, p.data); return `<div class="it" data-cli="${p.codcli}"><div class="st ${ped.length ? "ok" : "info"}">${ped.length ? "💰" : "📍"}</div><div class="bd">
        <div class="t">${esc(nomeCli(p.codcli))}</div><div class="d">${fmtDate(p.data).slice(0, 5)} · ${hm(p.inicio)}–${hm(p.fim)} · ${dur(p.duracao_seg)}${p.distancia_m != null ? ` · a ${p.distancia_m} m` : ""}</div>
        <div class="d">${ped.length ? "positivou " + brl(ped.reduce((s, x) => s + +x.valor, 0)) : "sem pedido no dia"}${S.rotVend.some((x) => x.codcli === p.codcli && C.visitaEm(x, p.data)) ? "" : " · fora do roteiro"}</div></div></div>`; }).join("") || `<div class="vazio">Nenhuma visita presencial registrada no período.</div>`}</div>
      <div class="ap-h">Não visitadas (roteiro)</div>
      <div class="lst">${naoVis.slice(0, 80).map((x) => `<div class="it" data-cli="${x.codcli}"><div class="st bad">✖</div><div class="bd"><div class="t">${esc(nomeCli(x.codcli))}</div><div class="d">${fmtDate(x.d)}${pedidosDe(x.codcli, x.d).length ? " · positivou sem visita presencial" : ""}${!S.geo.has(x.codcli) ? " · loja sem localização" : ""}</div></div></div>`).join("") || `<div class="vazio">Nenhuma.</div>`}</div>`;
    t.querySelectorAll("[data-p]").forEach((x) => x.onclick = () => { S.desPeriodo = x.dataset.p; render(); });
    ligarCliques(t);
  }

  // ------------------------------------------------------------------ OPORTUNIDADES (recompra) e ESTOQUE (contagem do promotor)
  async function carregarMix() {
    if (S.mix) return;
    const alvo = new Set(S.clientes.filter(doEscopo).map((c) => c.codcli));
    const baixar = () => tudo("mix", "codcli,codprod,descricao,embalagem,primeira_compra_periodo,ultima_compra,dias_sem_comprar,qtd_pedidos,qtd_total_comprada,preco_medio,estoque_disponivel_filial_1,cod_vendedor",
      (q) => S.sel ? q.eq("cod_vendedor", Number(S.sel)) : q);
    // só a carteira de um vendedor vai para o aparelho; a base inteira (admin/supervisor) não é guardada
    const rows = S.sel ? await D.comVersao("mix:" + S.sel, S.metas.mix || null, baixar) : await baixar();
    S.mix = rows.filter((r) => alvo.has(r.codcli) || !S.sel);
    S.mixSel = S.sel;
  }
  function mediaPedido(codcli) {
    const m = new Map();
    (S.mix || []).filter((r) => r.codcli === codcli).forEach((r) => { if (r.qtd_pedidos > 0) m.set(Number(r.codprod), (+r.qtd_total_comprada || 0) / r.qtd_pedidos); });
    return m;
  }
  function oportunidades() {
    const out = [];
    for (const r of S.mix || []) {
      if (!(r.qtd_pedidos >= 3) || !r.primeira_compra_periodo || !r.ultima_compra || r.dias_sem_comprar == null) continue;
      const intervalo = C.diffDias(r.primeira_compra_periodo, r.ultima_compra) / (r.qtd_pedidos - 1);
      if (!(intervalo >= 5)) continue;
      const atraso = r.dias_sem_comprar / intervalo;
      if (atraso < 1.3 || r.dias_sem_comprar > 180) continue;
      out.push({ ...r, intervalo: Math.round(intervalo), atraso, sugerido: Math.max(1, Math.round((+r.qtd_total_comprada || 0) / r.qtd_pedidos)), valor: ((+r.qtd_total_comprada || 0) / r.qtd_pedidos) * (+r.preco_medio || 0) });
    }
    return out;
  }
  function alertasDeEstoque() {
    const ult = new Map();
    S.promVisitas.filter((v) => doEscopo(v) && (v.contagem || []).length).forEach((v) => { const o = ult.get(v.codcli); if (!o || v.data > o.data) ult.set(v.codcli, v); });
    const out = [];
    for (const v of ult.values()) {
      const med = S.mix ? mediaPedido(v.codcli) : new Map();
      for (const i of v.contagem) {
        const q = +i.qtd || 0, m = med.get(Number(i.codprod));
        if (i.ruptura || q <= 0 || (m && q < m * 0.3)) out.push({ codcli: v.codcli, data: v.data, item: i, media: m, ruptura: i.ruptura || q <= 0, chave: v.chave });
      }
    }
    return out;
  }
  async function telaOportunidades(t) {
    t.innerHTML = `<div class="vazio"><span class="spinner dark"></span> Analisando o histórico de pedidos…</div>`;
    if (S.mix && S.mixSel !== S.sel) S.mix = null;
    try { await carregarMix(); } catch (e) { t.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; return; }
    const d = hoje();
    const rotHoje = new Set(S.rotVend.filter((x) => doEscopo(x) && C.visitaEm(x, d)).map((x) => x.codcli));
    let opps = oportunidades();
    if (S.oppFiltro === "roteiro") opps = opps.filter((o) => rotHoje.has(o.codcli));
    const porCli = new Map();
    opps.forEach((o) => { if (!porCli.has(o.codcli)) porCli.set(o.codcli, []); porCli.get(o.codcli).push(o); });
    const cli = [...porCli.entries()].map(([c, l]) => ({ c, l: l.sort((a, b) => b.valor - a.valor), v: l.reduce((s, o) => s + o.valor, 0) })).sort((a, b) => b.v - a.v);
    const est = alertasDeEstoque();
    t.innerHTML = `
      ${est.length ? `<div class="ap-h">⚠️ Estoque baixo nas lojas (contagem do promotor)</div><div class="lst">${est.slice(0, 40).map((a) => `<div class="it" data-cli="${a.codcli}"><div class="st ${a.ruptura ? "bad" : "warn"}">${a.ruptura ? "0" : "↓"}</div><div class="bd">
        <div class="t">${esc(nomeCli(a.codcli))}</div><div class="d">${esc(a.item.descricao || a.item.codprod)}: <b>${fmtInt.format(+a.item.qtd || 0)}</b> na gôndola${a.media ? ` · compra em média ${fmtInt.format(a.media)} por pedido` : ""}</div>
        <div class="d">contagem de ${fmtDate(a.data)} — ${a.ruptura ? "ruptura, oferecer reposição" : "estoque baixo, oferecer reposição"}</div></div></div>`).join("")}</div>` : ""}
      <div class="ap-h">💡 Recompra atrasada</div>
      <div class="chips">${[["roteiro", "Lojas do roteiro de hoje"], ["todas", "Toda a carteira"]].map(([v, l]) => `<span class="chip ${S.oppFiltro === v ? "on" : ""}" data-o="${v}">${l}</span>`).join("")}</div>
      <p class="muted" style="font-size:12.5px;margin:0 4px 8px">Itens que o cliente compra com frequência e já passaram do intervalo normal de recompra (≥ 1,3× o intervalo médio).</p>
      <div class="lst">${cli.slice(0, 60).map(({ c, l, v }) => `<div class="it" data-cli="${c}"><div class="st warn">${l.length}</div><div class="bd">
        <div class="t">${esc(nomeCli(c))} <span class="muted" style="font-weight:400">· potencial ${brl(v)}</span></div>
        ${l.slice(0, 4).map((o) => `<div class="d">• ${esc(o.descricao)} — compra a cada ~${o.intervalo} dias, está há <b>${o.dias_sem_comprar}</b> · sugerido ${fmtInt.format(o.sugerido)}${o.estoque_disponivel_filial_1 != null && o.estoque_disponivel_filial_1 <= 0 ? " · <span style='color:var(--bad)'>sem estoque no CD</span>" : ""}</div>`).join("")}
        ${l.length > 4 ? `<div class="d">+ ${l.length - 4} itens</div>` : ""}</div></div>`).join("") || `<div class="vazio">${S.oppFiltro === "roteiro" ? "Nenhuma recompra atrasada nas lojas do roteiro de hoje." : "Nenhuma recompra atrasada."}</div>`}</div>`;
    t.querySelectorAll("[data-o]").forEach((x) => x.onclick = () => { S.oppFiltro = x.dataset.o; render(); });
    ligarCliques(t);
  }

  // ------------------------------------------------------------------ EQUIPE (supervisor / admin)
  // v2: de cada visita presencial do mês, quantas tiveram pedido do mesmo cliente no mesmo dia
  function conversaoMes(cs) {
    const set = new Set(cs.map(Number)), ini = hoje().slice(0, 8) + "01", min = (S.cfg.permanencia_min || 3) * 60;
    const ped = new Set(S.pedidos.filter((p) => set.has(Number(p.cod_vendedor))).map((p) => p.codcli + "|" + p.data));
    const vis = S.presencas.filter((p) => set.has(Number(p.cod_vendedor)) && p.data >= ini && (p.duracao_seg || 0) >= min);
    const com = vis.filter((p) => ped.has(p.codcli + "|" + p.data)).length;
    return { visitas: vis.length, comPedido: com, taxa: vis.length ? com / vis.length : null };
  }
  function telaEquipe(t) {
    if (!SUP) { t.innerHTML = `<div class="vazio">Disponível para supervisores.</div>`; return; }
    const d = hoje();
    const linhas = vendedores().map(([c, n]) => ({ c, n, r: resumoDia(d, [c]), cv: conversaoMes([c]) })).sort((a, b) => b.r.pctProj - a.r.pctProj);
    const tot = resumoDia(d, linhas.map((l) => l.c));
    const cvTot = conversaoMes(linhas.map((l) => l.c));
    const txCv = (cv) => cv.taxa == null ? "sem visita registrada" : `${pct(cv.taxa)} (${cv.comPedido} de ${cv.visitas})`;
    const posMes = (r) => `${r.positivadosMes}/${r.carteira}${r.carteira ? ` (${pct(r.positivadosMes / r.carteira)})` : ""}${r.metaPositivacao ? ` · meta ${fmtInt.format(r.metaPositivacao)}` : ""}`;
    const atencao = linhas.filter((l) => l.r.metaMes > 0 && l.r.pctProj < .8).sort((a, b) => a.r.pctProj - b.r.pctProj);
    const semMeta = linhas.filter((l) => !(l.r.metaMes > 0)).length;
    t.innerHTML = `
      <div class="tiles">
        <div class="tile wide"><div class="l">Equipe no mês</div><div class="v">${pct(tot.pctMes)}<small> · ${brl(tot.realMes)} de ${brl(tot.metaMes)}</small></div>${barra(tot.pctMes)}<div class="s">GAP ${brl(tot.gap)} · projeção ${brl(tot.projecao)} (${pct(tot.pctProj)})</div></div>
        <div class="tile"><div class="l">Hoje</div><div class="v">${brl(tot.realDia)}</div><div class="s">meta ${brl(tot.metaDia)} (${pct(tot.pctDia)})</div></div>
        <div class="tile"><div class="l">Visitas / positivação</div><div class="v">${tot.visitadasPlanejadas}<small>/${tot.visitasPlanejadas}</small></div><div class="s">${tot.positivadosDia} positivadas hoje</div></div>
        <div class="tile"><div class="l">Positivação no mês</div><div class="v">${tot.carteira ? pct(tot.positivadosMes / tot.carteira) : "—"}</div><div class="s">${tot.positivadosMes} de ${tot.carteira} clientes compraram</div></div>
        <div class="tile"><div class="l">Visita que virou pedido</div><div class="v">${cvTot.taxa == null ? "—" : pct(cvTot.taxa)}</div><div class="s">${cvTot.visitas} visita(s) presencial(is) no mês</div></div>
      </div>
      ${atencao.length ? `<div class="ap-h">Precisam de atenção <span class="muted">projeção abaixo de 80% da meta</span></div>
      <div class="lst">${atencao.map(({ c, n, r }) => `<div class="it" data-v="${c}"><div class="st bad">${pct(r.pctProj).replace("%", "")}</div><div class="bd">
        <div class="t">${esc(n)}</div>
        <div class="d">Faltam ${brl(r.gap)} · precisa de ${brl(r.metaDia)} por dia útil (${r.dias.restantes} restante${r.dias.restantes === 1 ? "" : "s"})</div></div></div>`).join("")}</div>` : ""}
      ${semMeta ? `<div class="muted" style="font-size:12.5px;margin:6px 2px">${semMeta} vendedor(es) sem meta cadastrada neste mês — aparecem com 0%.</div>` : ""}
      <div class="ap-h">Por vendedor <span class="muted">toque para ver o dia dele</span></div>
      <div class="lst">${linhas.map(({ c, n, r, cv }) => `<div class="it" data-v="${c}"><div class="st ${corPct(r.pctProj)}">${pct(r.pctProj).replace("%", "")}</div><div class="bd">
        <div class="t">${esc(n)}</div>
        <div class="d">Mês ${pct(r.pctMes)} · proj. ${pct(r.pctProj)} · GAP ${brl(r.gap)}</div>
        <div class="d">Hoje ${brl(r.realDia)} de ${brl(r.metaDia)} · visitas ${r.visitadasPlanejadas}/${r.visitasPlanejadas} · ${r.positivadosDia} posit.${r.entregas.problema ? ` · <span style="color:var(--bad)">${r.entregas.problema} entrega(s) c/ problema</span>` : ""}</div>
        <div class="d">Positivação no mês ${posMes(r)} · visita→pedido ${txCv(cv)}</div>
        ${barra(r.pctMes)}</div></div>`).join("")}</div>`;
    t.querySelectorAll("[data-v]").forEach((x) => x.onclick = () => { S.sel = x.dataset.v; LS.set("mc.sel", S.sel); casco(); ir("inicio"); });
    t.insertAdjacentHTML("afterbegin", `<div id="eqAtiv"></div>`);
    pintarAtivacao();
  }
  // Ativação da equipe: quem entrou, quem conectou Telegram, notificação e localização, quem registra contato
  async function pintarAtivacao() {
    if (!X.ativ || Date.now() - X.ativ.em > 5 * 60e3) {
      const { data, error } = await sb.rpc("equipe_ativacao");
      if (error || !data) { X.ativ = { rows: null, em: Date.now() }; } else X.ativ = { rows: data, em: Date.now() };
    }
    const box = el("eqAtiv"); if (!box || !X.ativ.rows || S.rota !== "equipe") return;
    const vs = X.ativ.rows.filter((u) => u.role === "vendedor"), n = vs.length || 1, ha7 = Date.now() - 7 * 864e5;
    const entrou = (u) => u.ultimo_acesso && +new Date(u.ultimo_acesso) >= ha7;
    const falta = (u) => [!u.ultimo_acesso ? "nunca entrou" : !entrou(u) ? `sem entrar há ${Math.round((Date.now() - +new Date(u.ultimo_acesso)) / 864e5)} dias` : "", !u.tem_telegram ? "sem Telegram" : "", !u.tem_push ? "sem notificação" : "", !(+u.presencas_7d) ? "sem presença na loja" : "", !(+u.contatos_7d) ? "sem contato registrado" : ""].filter(Boolean);
    const cont = (f) => vs.filter(f).length;
    const cobrar = vs.map((u) => ({ u, f: falta(u) })).filter((x) => x.f.length).sort((a, b) => b.f.length - a.f.length || a.u.nome.localeCompare(b.u.nome, "pt-BR"));
    box.innerHTML = `<div class="ap-h">Ativação da equipe <span class="muted">${vs.length} vendedores · últimos 7 dias</span></div>
      <div class="tiles">
        <div class="tile"><div class="l">Entraram no sistema</div><div class="v">${cont(entrou)}<small>/${vs.length}</small></div>${barra(cont(entrou) / n)}</div>
        <div class="tile"><div class="l">📲 Telegram conectado</div><div class="v">${cont((u) => u.tem_telegram)}<small>/${vs.length}</small></div>${barra(cont((u) => u.tem_telegram) / n)}</div>
        <div class="tile"><div class="l">📍 Presença na loja</div><div class="v">${cont((u) => +u.presencas_7d > 0)}<small>/${vs.length}</small></div>${barra(cont((u) => +u.presencas_7d > 0) / n)}</div>
        <div class="tile"><div class="l">✍ Registraram contato</div><div class="v">${cont((u) => +u.contatos_7d > 0)}<small>/${vs.length}</small></div>${barra(cont((u) => +u.contatos_7d > 0) / n)}</div>
      </div>
      ${cobrar.length ? `<details style="margin:8px 2px 0"${cobrar.length <= 12 ? " open" : ""}><summary class="muted" style="cursor:pointer;font-size:13px">Para cobrar (${cobrar.length})</summary>
        <div class="lst" style="margin-top:6px">${cobrar.map(({ u, f }) => `<div class="it"><div class="st ${f.length >= 4 ? "bad" : "warn"}">${f.length}</div><div class="bd"><div class="t">${esc(u.nome)}</div><div class="d">${f.map(esc).join(" · ")}</div></div></div>`).join("")}</div></details>` : `<div class="msg ok" style="margin-top:8px">Toda a equipe está ativa.</div>`}`;
  }

  // ------------------------------------------------------------------ COMPARATIVO DO MÊS (v2)
  // Venda líquida do mês até hoje x mesmo mês do ano passado até o mesmo dia: cliente x vendedor x supervisor.
  // Dados: tabela comparativo_mes, alimentada pelo agente (rotina COMP).
  const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  const r2 = (v) => Math.round((+v || 0) * 100) / 100;
  function compClasse(r) {
    const v = r2((+r.liq_atual || 0) - (+r.liq_ant_parcial || 0));
    if (v < 0) return "queda";
    if (v > 0) return "cresc";
    return (+r.compras_atual || 0) === 0 && (+r.compras_ant || 0) > 0 ? "aberto" : "estavel";
  }
  function compSoma(rows) {
    const s = { atual: 0, antParcial: 0, antFechado: 0, clientes: rows.length, compraram: 0, aberto: 0, abertoValor: 0, queda: 0, cresc: 0 };
    rows.forEach((r) => {
      s.atual += +r.liq_atual || 0; s.antParcial += +r.liq_ant_parcial || 0; s.antFechado += +r.liq_ant_fechado || 0;
      if ((+r.compras_atual || 0) > 0) s.compraram++;
      const c = compClasse(r);
      if (c === "aberto") { s.aberto++; s.abertoValor += +r.liq_ant_fechado || 0; } else if (c === "queda") s.queda++; else if (c === "cresc") s.cresc++;
    });
    s.variacao = r2(s.atual - s.antParcial); s.pct = s.antParcial > 0 ? s.variacao / s.antParcial : null;
    return s;
  }
  async function carregarComparativo() {
    const m = await sb.from("comparativo_mes_meta").select("*").eq("id", 1).maybeSingle();
    if (m.error) { S.comp = { erro: /does not exist|schema cache|relation/i.test(m.error.message) ? "tabela" : m.error.message, em: Date.now() }; return; }
    if (!m.data || !m.data.atualizado_em) { S.comp = { erro: "vazio", em: Date.now() }; return; }
    try {
      const rows = await D.comVersao("comparativo", m.data.atualizado_em, () => tudo("comparativo_mes", "*"));
      S.comp = { meta: m.data, rows, em: Date.now() };
    } catch (e) { S.comp = { erro: e.message, em: Date.now() }; }
  }
  // ---- Exportar o comparativo em PDF, um arquivo por vendedor (modelo "Vendas <mês> <ano> - VENDEDOR.pdf").
  // Um vendedor: baixa o PDF. Um supervisor ou toda a equipe: baixa um .zip com uma pasta por supervisor.
  // O jsPDF, o JSZip e o desenho do relatório (relatorio-comparativo.js) só são carregados quando alguém pede.
  const LIBS_PDF = ["https://cdn.jsdelivr.net/npm/jspdf@4.2.1/dist/jspdf.umd.min.js", "relatorio-comparativo.js"];
  const LIB_ZIP = "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js";
  const scripts = {};
  const carregarScript = (src) => scripts[src] || (scripts[src] = new Promise((ok, falha) => {
    const e = document.createElement("script"); e.src = src; e.onload = () => ok();
    e.onerror = () => { delete scripts[src]; e.remove(); falha(new Error("Não consegui carregar o gerador de PDF. Verifique a internet e tente de novo.")); };
    document.head.appendChild(e);
  }));
  function baixarArquivo(blob, nome) {
    const url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url; a.download = nome; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const nomePasta = (n) => String(n || "Sem supervisor").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim() || "Sem supervisor";
  // escopo: { tipo: "vendedor", cod } | { tipo: "supervisor", cod } | { tipo: "todos" }
  async function compExportar(escopo, botao) {
    if (!S.comp || !S.comp.rows || S.exportando) return;
    const rotulo = botao ? botao.textContent : "";
    const avisar = (m) => { if (botao && botao.isConnected) botao.textContent = m; };
    S.exportando = true; if (botao) botao.disabled = true; avisar("Preparando…");
    try {
      const todas = S.comp.rows, mesAtual = todas[0].mes_atual;
      const porVend = new Map();
      todas.forEach((r) => {
        if (r.cod_vendedor == null) return;
        if (escopo.tipo === "vendedor" && Number(r.cod_vendedor) !== Number(escopo.cod)) return;
        if (escopo.tipo === "supervisor" && String(r.cod_supervisor ?? 0) !== String(escopo.cod)) return;
        const k = Number(r.cod_vendedor);
        if (!porVend.has(k)) porVend.set(k, { cod: k, vendedor: r.vendedor || "Vendedor " + k, supervisor: r.supervisor || "Sem supervisor", rows: [] });
        porVend.get(k).rows.push(r);
      });
      const vends = [...porVend.values()].sort((a, b) => a.supervisor.localeCompare(b.supervisor, "pt-BR") || a.vendedor.localeCompare(b.vendedor, "pt-BR"));
      if (!vends.length) throw new Error("Não há vendedores com movimento para exportar.");
      for (const src of LIBS_PDF) await carregarScript(src);
      const JsPDF = window.jspdf && window.jspdf.jsPDF;
      if (!JsPDF || !window.MixRelComp) throw new Error("O gerador de PDF não carregou. Tente de novo.");
      const geradoEm = new Date();
      const pdfDe = (v) => MixRelComp.montar(JsPDF, { ...v, mesAtual, geradoEm });
      if (vends.length === 1 && escopo.tipo === "vendedor") {
        baixarArquivo(pdfDe(vends[0]).output("blob"), MixRelComp.nomeArquivo(vends[0].vendedor, mesAtual));
        toast("PDF gerado: " + MixRelComp.nomeArquivo(vends[0].vendedor, mesAtual));
        return;
      }
      await carregarScript(LIB_ZIP);
      if (!window.JSZip) throw new Error("O compactador (.zip) não carregou. Tente de novo.");
      const zip = new JSZip(), usados = new Set();
      for (let i = 0; i < vends.length; i++) {
        avisar(`Gerando ${i + 1} de ${vends.length}…`);
        await new Promise((r) => setTimeout(r, 0));   // deixa a tela respirar entre um PDF e outro
        const v = vends[i];
        let caminho = `${nomePasta(v.supervisor)}/${MixRelComp.nomeArquivo(v.vendedor, mesAtual)}`;
        if (usados.has(caminho.toLowerCase())) caminho = caminho.replace(/\.pdf$/, ` (${v.cod}).pdf`);   // dois vendedores com o mesmo nome
        usados.add(caminho.toLowerCase());
        zip.file(caminho, pdfDe(v).output("arraybuffer"));
      }
      avisar("Compactando…");
      const base = MixRelComp.nomeArquivo("", mesAtual).replace(/ - .*$/, "");
      const nomeZip = escopo.tipo === "supervisor" ? `${base} - ${nomePasta(vends[0].supervisor)}.zip` : `${base} - por supervisor.zip`;
      baixarArquivo(await zip.generateAsync({ type: "blob", compression: "DEFLATE" }), nomeZip);
      toast(`${vends.length} PDFs gerados em ${nomeZip}`);
    } catch (e) { toast(e.message, "err"); }
    finally { S.exportando = false; if (botao && botao.isConnected) { botao.disabled = false; botao.textContent = rotulo; } }
  }
  function ligarExportar(t) {
    t.querySelectorAll("[data-exp]").forEach((b) => b.onclick = (e) => {
      e.stopPropagation();
      const tipo = b.dataset.exp;
      compExportar(tipo === "vendedor" ? { tipo, cod: S.sel } : tipo === "supervisor" ? { tipo, cod: b.dataset.cod } : { tipo: "todos" }, b);
    });
  }

  function telaComparativo(t) {
    const recarregar = () => carregarComparativo().then(() => { if (S.rota === "comparativo") render(); });
    if (!S.comp) { t.innerHTML = `<div class="vazio">Carregando o comparativo…</div>`; recarregar(); return; }
    if (S.comp.erro) {
      const msg = S.comp.erro === "tabela" ? "A tabela do comparativo ainda não foi criada no banco (schema_comparativo.sql)."
        : S.comp.erro === "vazio" ? "O comparativo ainda não recebeu dados. Ele é preenchido pelo agente do Winthor (rotina COMP)."
        : "Não foi possível carregar o comparativo: " + S.comp.erro;
      t.innerHTML = `<div class="vazio">${esc(msg)}<br><button class="btn sm" id="cpDeNovo" style="margin-top:10px">Tentar de novo</button></div>`;
      el("cpDeNovo").onclick = () => { S.comp = null; render(); };
      return;
    }
    if (Date.now() - S.comp.em > 10 * 60e3) { S.comp.em = Date.now(); recarregar(); }   // confere em segundo plano se a base mudou
    const todas = S.comp.rows;
    const rows = S.sel ? todas.filter((r) => Number(r.cod_vendedor) === Number(S.sel)) : todas;
    if (!rows.length) { t.innerHTML = `<div class="vazio">Sem movimento para comparar neste mês.</div>`; return; }
    const ref = todas[0], [ay, am] = String(ref.mes_atual || hoje()).slice(0, 10).split("-").map(Number);
    const mesA = `${MESES[am - 1]}/${ay}`, mesB = `${MESES[am - 1]}/${ay - 1}`;
    const corte = ref.corte ? String(ref.corte).slice(8, 10) + "/" + String(ref.corte).slice(5, 7) : "";
    const sinal = (v) => (v > 0 ? "▲ +" : v < 0 ? "▼ −" : "") + brl(Math.abs(v));
    const pp = (x) => x == null ? "—" : (x > 0 ? "+" : "") + pct(x);
    const cor = (v) => v > 0 ? "ok" : v < 0 ? "bad" : "";
    const s = compSoma(rows);
    const resultado = s.variacao > 0 ? "Crescimento" : s.variacao < 0 ? "Queda" : "Estável";
    const topo = `
      <div class="tiles">
        <div class="tile"><div class="l">${mesA} até agora</div><div class="v">${brl(s.atual)}</div><div class="s">${s.compraram} de ${s.clientes} clientes já compraram</div></div>
        <div class="tile"><div class="l">${mesB} até o mesmo dia</div><div class="v">${brl(s.antParcial)}</div><div class="s">mês fechado: ${brl(s.antFechado)}</div></div>
        <div class="tile"><div class="l">Resultado: ${resultado}</div><div class="v" style="color:var(--${s.variacao < 0 ? "bad" : "ok"})">${sinal(s.variacao)}</div><div class="s">${pp(s.pct)} sobre o mesmo período de ${ay - 1}</div></div>
        <div class="tile"><div class="l">Ainda não compraram</div><div class="v">${s.aberto}<small> cliente(s)</small></div><div class="s">compraram ${brl(s.abertoValor)} em ${mesB}</div></div>
      </div>
      <p class="muted" style="font-size:12.5px;margin:8px 2px">Venda líquida (faturado menos devoluções)${corte ? `, até ${corte}` : ""}. ${s.antFechado > 0 ? `O já vendido em ${mesA} equivale a ${pct(s.atual / s.antFechado)} de todo o ${mesB}.` : ""}</p>
      <div class="acts" style="margin:0 2px 4px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">${SUP && !S.sel
        ? `<button class="btn sm ghost" data-exp="todos">⬇ Baixar PDFs de todos (pasta por supervisor)</button><span class="muted" style="font-size:12.5px">Um PDF por vendedor, num arquivo .zip. Para um só, escolha o vendedor no topo.</span>`
        : `<button class="btn sm ghost" data-exp="vendedor">⬇ Baixar PDF deste vendedor</button>`}</div>`;

    // Visão da equipe: supervisor -> vendedores (toque no vendedor para ver os clientes)
    if (SUP && !S.sel) {
      const sups = new Map();
      rows.forEach((r) => {
        const ks = r.cod_supervisor ?? 0, kv = r.cod_vendedor ?? 0;
        if (!sups.has(ks)) sups.set(ks, { cod: ks, nome: r.supervisor || "Sem supervisor", rows: [], vends: new Map() });
        const g = sups.get(ks); g.rows.push(r);
        if (!g.vends.has(kv)) g.vends.set(kv, { cod: kv, nome: r.vendedor || "Sem vendedor", rows: [] });
        g.vends.get(kv).rows.push(r);
      });
      const blocos = [...sups.values()].map((g) => ({ ...g, s: compSoma(g.rows) })).sort((a, b) => a.s.variacao - b.s.variacao);
      t.innerHTML = topo + blocos.map((g) => `
        <div class="ap-h"><span>${esc(g.nome)} <button class="chip" data-exp="supervisor" data-cod="${esc(g.cod)}" title="Baixar um .zip com o PDF de cada vendedor deste supervisor" style="margin-left:6px">⬇ PDFs</button></span> <span class="muted">${brl(g.s.atual)} · ${sinal(g.s.variacao)} (${pp(g.s.pct)})</span></div>
        <div class="lst">${[...g.vends.values()].map((v) => ({ ...v, s: compSoma(v.rows) })).sort((a, b) => a.s.variacao - b.s.variacao).map((v) => `<div class="it" ${v.cod ? `data-cv="${v.cod}"` : ""}><div class="st ${cor(v.s.variacao)}">${v.s.variacao > 0 ? "▲" : v.s.variacao < 0 ? "▼" : "•"}</div><div class="bd">
          <div class="t">${esc(v.nome)}</div>
          <div class="d">${mesA} ${brl(v.s.atual)} · ${mesB} até o mesmo dia ${brl(v.s.antParcial)} · ${sinal(v.s.variacao)} (${pp(v.s.pct)})</div>
          <div class="d">${v.s.compraram}/${v.s.clientes} compraram · ${v.s.aberto} ainda não (${brl(v.s.abertoValor)} em ${mesB}) · ${v.s.queda} em queda</div></div><div class="rt">›</div></div>`).join("")}</div>`).join("");
      t.querySelectorAll("[data-cv]").forEach((x) => x.onclick = () => { S.sel = x.dataset.cv; LS.set("mc.sel", S.sel); casco(); render(); });
      ligarExportar(t);
      return;
    }

    // Visão do vendedor: clientes em queda, em crescimento e os que ainda não compraram
    const v = (r) => r2((+r.liq_atual || 0) - (+r.liq_ant_parcial || 0));
    const tel = (x) => { const d = String(x || "").replace(/\D/g, ""); return d ? ` · <a href="tel:${d}">${esc(x)}</a>` : ""; };
    const grupos = { queda: [], cresc: [], aberto: [] };
    rows.forEach((r) => { const c = compClasse(r); if (grupos[c]) grupos[c].push(r); });
    grupos.queda.sort((a, b) => v(a) - v(b)); grupos.cresc.sort((a, b) => v(b) - v(a)); grupos.aberto.sort((a, b) => (+b.liq_ant_fechado || 0) - (+a.liq_ant_fechado || 0));
    const linha = (r, cls) => `<div class="it"><div class="st ${cls}">${cls === "bad" ? "▼" : "▲"}</div><div class="bd">
      <div class="t">${esc(r.cliente || "Cliente " + r.codcli)}</div>
      <div class="d">${mesB} até o mesmo dia ${brl(r.liq_ant_parcial)} → ${mesA} ${brl(r.liq_atual)} · ${sinal(v(r))}${+r.liq_ant_parcial > 0 ? ` (${pp(v(r) / +r.liq_ant_parcial)})` : ""}</div>
      <div class="d">${mesB} fechado ${brl(r.liq_ant_fechado)}${tel(r.telefone)}</div></div></div>`;
    const LIM = 100;
    t.innerHTML = topo + `
      ${grupos.queda.length ? `<div class="ap-h">▼ Clientes em queda <span class="muted">${grupos.queda.length} · ${sinal(grupos.queda.reduce((a, r) => a + v(r), 0))}</span></div><div class="lst">${grupos.queda.map((r) => linha(r, "bad")).join("")}</div>` : ""}
      ${grupos.cresc.length ? `<div class="ap-h">▲ Clientes em crescimento <span class="muted">${grupos.cresc.length} · ${sinal(grupos.cresc.reduce((a, r) => a + v(r), 0))}</span></div><div class="lst">${grupos.cresc.map((r) => linha(r, "ok")).join("")}</div>` : ""}
      ${grupos.aberto.length ? `<div class="ap-h">● Ainda não compraram em ${mesA} <span class="muted">${grupos.aberto.length} · ${brl(s.abertoValor)} em ${mesB}</span></div>
        <div class="lst">${grupos.aberto.slice(0, LIM).map((r) => `<div class="it"><div class="st warn">●</div><div class="bd"><div class="t">${esc(r.cliente || "Cliente " + r.codcli)}</div><div class="d">Comprou ${brl(r.liq_ant_fechado)} em ${mesB}${tel(r.telefone)}</div></div></div>`).join("")}</div>
        ${grupos.aberto.length > LIM ? `<p class="muted" style="font-size:12.5px;margin:6px 2px">… e mais ${grupos.aberto.length - LIM} clientes, que somaram ${brl(grupos.aberto.slice(LIM).reduce((a, r) => a + (+r.liq_ant_fechado || 0), 0))} em ${mesB}.</p>` : ""}` : ""}`;
    ligarExportar(t);
  }

  // ------------------------------------------------------------------ CLIENTES PARA CONTATAR (fila de contato)
  // Junta num lugar só quem o vendedor precisa procurar: lembretes, clientes que passaram de 30/60/90 dias sem
  // comprar (ordenados pelo que costumam comprar) e quem comprou no mesmo mês do ano passado e ainda não comprou.
  // Em cada cliente dá para registrar o contato; o supervisor vê quanto da fila foi trabalhado.
  async function carregarV3m() {
    if (X.v3m || X.v3mPedindo) return;
    X.v3mPedindo = true;
    try {
      const m = await sb.from("vendas_3m_meta").select("atualizado_em").eq("id", 1).maybeSingle();
      const rows = m.data && m.data.atualizado_em ? await D.comVersao("v3m", m.data.atualizado_em, () => tudo("vendas_3m", "codcli,media_vlr_3m")) : [];
      X.v3m = new Map(rows.map((r) => [Number(r.codcli), +r.media_vlr_3m || 0]));
    } catch (_) { X.v3m = new Map(); }
    X.v3mPedindo = false;
    if (S.rota === "fila") render();
  }
  const FAIXAS_RISCO = [["f30", "31 a 60 dias", 30, 60], ["f60", "61 a 90 dias", 60, 90], ["f90", "91 a 180 dias", 90, 180]];
  function filaDe(cs) {
    const set = new Set(cs.map(Number)), meu = (x) => set.has(Number(x.cod_vendedor));
    const aberto = new Map((S.comp && S.comp.rows ? S.comp.rows : []).filter((r) => meu(r) && compClasse(r) === "aberto").map((r) => [Number(r.codcli), r]));
    const ref = (codcli) => Math.max((X.v3m && X.v3m.get(Number(codcli))) || 0, +(aberto.get(Number(codcli)) || {}).liq_ant_fechado || 0);
    const itens = new Map();
    const por = (codcli) => { const k = Number(codcli); if (!itens.has(k)) { const c = S.cli.get(k) || { codcli: k }; itens.set(k, { codcli: k, c, ref: ref(k), media: (X.v3m && X.v3m.get(k)) || 0 }); } return itens.get(k); };
    S.clientes.filter(meu).forEach((c) => { const d = Number(c.dias_sem_comprar); const f = FAIXAS_RISCO.find((x) => d > x[2] && d <= x[3]); if (f) { const it = por(c.codcli); it.faixa = f[0]; it.dias = d; } });
    aberto.forEach((r, k) => { const it = por(k); it.aberto = r; if (!it.c.cliente) it.c = { ...it.c, cliente: r.cliente, telefone: r.telefone, cod_vendedor: r.cod_vendedor, cod_supervisor: r.cod_supervisor }; else if (!it.c.telefone && r.telefone) it.c = { ...it.c, telefone: r.telefone }; });
    const ha7 = new Date(Date.now() - 7 * 864e5).toISOString();
    const contatos = X.contatos.filter(meu);
    contatos.forEach((k) => { const it = itens.get(Number(k.codcli)); if (it && (!it.ult || k.criado_em > it.ult.criado_em)) it.ult = k; });
    lembretes().forEach((k) => { if (meu(k) || set.has(Number((S.cli.get(k.codcli) || {}).cod_vendedor))) por(k.codcli).lembrete = k; });
    const lista = [...itens.values()].sort((a, b) => (b.lembrete ? 1 : 0) - (a.lembrete ? 1 : 0) || b.ref - a.ref || (b.dias || 0) - (a.dias || 0));
    const rec = contatos.filter((k) => k.criado_em >= ha7);
    const virou = (k) => k.resultado === "pedido" || S.pedidos.some((p) => p.codcli === k.codcli && p.data >= String(k.criado_em).slice(0, 10));
    return { lista, contatos7: rec.length, clientes7: new Set(rec.map((k) => k.codcli)).size, pedidos7: new Set(rec.filter(virou).map((k) => k.codcli)).size,
      risco: lista.filter((i) => i.faixa).length, valorRisco: lista.filter((i) => i.faixa).reduce((a, i) => a + i.ref, 0), aberto: aberto.size };
  }
  function telaFila(t) {
    carregarV3m();
    if (!S.comp) carregarComparativo().then(() => { if (S.rota === "fila") render(); });
    const semBanco = X.semTabelas ? `<div class="msg info">O registro de contatos e os lembretes ainda não foram criados no banco (schema_acompanhamento.sql). A lista abaixo já funciona.</div>` : "";
    // visão da equipe: quanto da fila cada vendedor trabalhou
    if (SUP && !S.sel) {
      const linhas = vendedores().map(([c, n]) => ({ c, n, f: filaDe([c]) })).filter((l) => l.f.lista.length || l.f.contatos7).sort((a, b) => b.f.valorRisco - a.f.valorRisco);
      const tot = filaDe(linhas.map((l) => l.c));
      t.innerHTML = `${semBanco}
        <div class="tiles">
          <div class="tile"><div class="l">⚠️ Clientes em risco</div><div class="v">${tot.risco}</div><div class="s">31 a 180 dias sem comprar · valem cerca de ${brl(tot.valorRisco)}/mês</div></div>
          <div class="tile"><div class="l">🎯 Ainda não compraram no mês</div><div class="v">${tot.aberto}</div><div class="s">compraram no mesmo mês do ano passado</div></div>
          <div class="tile"><div class="l">✍ Clientes contatados em 7 dias</div><div class="v">${tot.clientes7}</div><div class="s">${tot.contatos7} contato(s) registrado(s)</div></div>
          <div class="tile"><div class="l">🧾 Viraram pedido</div><div class="v">${tot.pedidos7}<small>${tot.clientes7 ? " · " + pct(tot.pedidos7 / tot.clientes7) : ""}</small></div><div class="s">dos clientes contatados</div></div>
        </div>
        <div class="ap-h">Por vendedor <span class="muted">toque para ver a fila</span></div>
        <div class="lst">${linhas.map(({ c, n, f }) => `<div class="it" data-cv="${c}"><div class="st ${f.clientes7 ? "ok" : f.risco ? "bad" : ""}">${f.clientes7 || "0"}</div><div class="bd">
          <div class="t">${esc(n)}</div>
          <div class="d">${f.risco} em risco (${brl(f.valorRisco)}/mês) · ${f.aberto} ainda não compraram no mês</div>
          <div class="d">${f.clientes7 ? `${f.clientes7} cliente(s) contatado(s) em 7 dias · ${f.pedidos7} virou(aram) pedido` : `<span style="color:var(--bad)">nenhum contato registrado em 7 dias</span>`}</div></div><div class="rt">›</div></div>`).join("") || `<div class="vazio">Nenhum cliente na fila.</div>`}</div>`;
      t.querySelectorAll("[data-cv]").forEach((x) => x.onclick = () => { S.sel = x.dataset.cv; LS.set("mc.sel", S.sel); casco(); render(); });
      return;
    }
    const f = filaDe(cods()), fl = S.filaFiltro || "todos";
    const lista = f.lista.filter((i) => fl === "todos" || (fl === "lembrete" ? i.lembrete : fl === "aberto" ? i.aberto : i.faixa === fl));
    const n = (k) => f.lista.filter((i) => (k === "lembrete" ? i.lembrete : k === "aberto" ? i.aberto : i.faixa === k)).length;
    const LIM = 80;
    t.innerHTML = `${semBanco}
      <div class="tiles">
        <div class="tile" data-ff="lembrete"><div class="l">⏰ Lembretes de hoje</div><div class="v">${n("lembrete")}</div><div class="s">retornos que você marcou</div></div>
        <div class="tile" data-ff="todos"><div class="l">⚠️ Em risco</div><div class="v">${f.risco}</div><div class="s">31 a 180 dias sem comprar · ${brl(f.valorRisco)}/mês</div></div>
        <div class="tile" data-ff="aberto"><div class="l">🎯 Ainda não compraram no mês</div><div class="v">${f.aberto}</div><div class="s">compraram no mesmo mês do ano passado</div></div>
        <div class="tile"><div class="l">✍ Contatados em 7 dias</div><div class="v">${f.clientes7}</div><div class="s">${f.pedidos7} virou(aram) pedido</div></div>
      </div>
      <div class="chips" style="margin-top:10px">${[["todos", "Todos"], ["lembrete", "Lembretes"], ...FAIXAS_RISCO.map((x) => [x[0], x[1]]), ["aberto", "Não compraram no mês"]].map(([v, l]) => `<span class="chip ${fl === v ? "on" : ""}" data-ff="${v}">${l}${v === "todos" ? "" : " · " + n(v)}</span>`).join("")}</div>
      <div class="lst">${lista.slice(0, LIM).map((i) => { const tit = X.titulos.get(i.codcli), tel = String(i.c.telefone || "").replace(/\D/g, ""); return `<div class="it"><div class="st ${i.lembrete ? "warn" : i.faixa === "f90" ? "bad" : i.faixa ? "warn" : ""}">${i.lembrete ? "⏰" : i.dias ? i.dias : "🎯"}</div><div class="bd" data-cli="${i.codcli}">
          <div class="t">${esc(i.c.fantasia || i.c.cliente || "Cliente " + i.codcli)}</div>
          <div class="d">${[i.dias ? `${i.dias} dias sem comprar` : "", i.media ? `média de ${brl(i.media)}/mês nos últimos 3 meses` : "", i.aberto ? `comprou ${brl(i.aberto.liq_ant_fechado)} no mesmo mês do ano passado` : ""].filter(Boolean).join(" · ")}</div>
          ${i.lembrete ? `<div class="d"><b>Lembrete${i.lembrete.retornar_em < hoje() ? " atrasado" : ""}:</b> ${esc(i.lembrete.obs || "voltar a falar")} (${dm(i.lembrete.retornar_em)})</div>` : ""}
          ${tit ? `<div class="d" style="color:var(--bad)">💳 ${fmtBRL.format(+tit.valor || 0)} vencido há ${tit.dias_atraso} dias${tit.bloqueado ? " · bloqueado" : ""}</div>` : ""}
          ${i.ult ? `<div class="d">Último contato: ${dm(i.ult.criado_em)} · ${TIPO_CONTATO[i.ult.tipo] || "contato"} · ${RES_CONTATO[i.ult.resultado] || ""}</div>` : ""}
          <div class="acts">${tel ? `<a class="chip" href="tel:${tel}">📞 ${esc(i.c.telefone)}</a>` : ""}<span class="chip" data-contato="${i.codcli}">✍ Registrar contato</span>${i.lembrete ? `<span class="chip" data-feito="${i.lembrete.id}">✔ Já resolvi</span>` : ""}</div>
        </div></div>`; }).join("") || `<div class="vazio">${f.lista.length ? "Nenhum cliente neste filtro." : "Nenhum cliente na fila: carteira em dia."}</div>`}</div>
      ${lista.length > LIM ? `<p class="muted" style="font-size:12.5px;margin:6px 2px">… e mais ${lista.length - LIM} clientes. Use os filtros para ver os demais.</p>` : ""}`;
    t.querySelectorAll("[data-ff]").forEach((x) => x.onclick = () => { S.filaFiltro = x.dataset.ff; render(); });
    t.querySelectorAll("[data-cli]").forEach((x) => x.onclick = (e) => { if (e.target.closest(".acts")) return; abrirLoja(+x.dataset.cli); });
    ligarAcompanhamento(t);
  }

  // ------------------------------------------------------------------ HISTÓRICO DO CLIENTE (mês a mês)
  // Uma linha por cliente (ou por vendedor, na visão da equipe) e uma coluna por mês. As duas primeiras colunas
  // comparam o mês de referência com o mesmo mês do ano anterior. Dados: tabela cliente_historico (rotina HIST do agente).
  const HIST_MET = [["valor", "Valor (R$)"], ["mix", "Mix (produtos)"], ["compras", "Compras (notas)"]];
  const HIST_FIL = [["todos", "Todos"], ["queda", "Em queda"], ["cresc", "Em crescimento"], ["sem", "Sem compra no mês"], ["novo", "Não compravam há um ano"]];
  const HIST_ORD = [["nome", "Nome"], ["valor", "Maior no mês"], ["queda", "Maior queda"], ["cresc", "Maior crescimento"], ["total", "Maior em 12 meses"]];
  const mesRot = (iso) => `${MESES[+iso.slice(5, 7) - 1]}/${iso.slice(2, 4)}`;
  const mesMenos = (iso, n) => { let y = +iso.slice(0, 4), m = +iso.slice(5, 7) - 1 - n; y += Math.floor(m / 12); m = ((m % 12) + 12) % 12; return `${y}-${String(m + 1).padStart(2, "0")}-01`; };
  const histEquipe = () => !S.sel && P.role !== "vendedor";
  async function carregarHistorico() {
    const H = S.hist;
    const chave = H.cliQ ? "c:" + H.cliQ : histEquipe() ? "equipe" : "v" + (S.sel || P.cod_vendedor || "");
    if (H.chave === chave && (H.linhas || H.carregando || H.erro)) return;
    H.chave = chave; H.carregando = true; H.erro = null; H.linhas = null;
    try {
      const m = await sb.from("cliente_historico_meta").select("*").eq("id", 1).maybeSingle();
      if (m.error) throw new Error(/does not exist|schema cache|relation/i.test(m.error.message) ? "tabela" : m.error.message);
      if (!m.data || !m.data.atualizado_em) throw new Error("vazio");
      let rows;
      if (chave === "equipe") {
        rows = await D.comVersao("hist:equipe", m.data.atualizado_em, async () => {
          const out = [];
          for (let de = 0; de < 30000; de += 1000) { const { data, error } = await sb.rpc("historico_equipe").range(de, de + 999); if (error) throw error; out.push(...(data || [])); if (!data || data.length < 1000) break; }
          return out;
        });
      } else if (H.cliQ) {
        // busca de cliente em toda a base que o usuário pode ver (nome ou código), sem depender do vendedor escolhido
        const q = H.cliQ, num = /^\d{1,9}$/.test(q) ? Number(q) : null, limpo = q.replace(/[%_,()*\\]/g, " ").trim();
        rows = []; H.cortado = false;
        for (let de = 0; ; de += 1000) {
          let c = sb.from("cliente_historico").select("codcli,cliente,vendedor,mes,valor,mix,compras").order("codcli").order("mes").range(de, de + 999);
          c = num != null ? c.eq("codcli", num) : c.ilike("cliente", `%${limpo}%`);
          const { data, error } = await c; if (error) throw error;
          rows.push(...(data || [])); if (!data || data.length < 1000) break;
          if (rows.length >= 8000) { H.cortado = true; break; }
        }
      } else {
        const cod = Number(S.sel || P.cod_vendedor);
        rows = await D.comVersao("hist:" + chave, m.data.atualizado_em, () => tudo("cliente_historico", "codcli,cliente,mes,valor,mix,compras", (q) => cod ? q.eq("cod_vendedor", cod) : q));
      }
      if (S.hist !== H || H.chave !== chave) return;
      // agrupa: uma linha por cliente (ou vendedor), com um mapa mês -> números
      const mapa = new Map(), equipe = chave === "equipe";
      rows.forEach((r) => {
        const id = equipe ? r.cod_vendedor : r.codcli; if (id == null) return;
        let l = mapa.get(id); if (!l) { l = { id, nome: equipe ? (r.vendedor || "Vendedor " + id) : (r.cliente || "Cliente " + id), sub: equipe ? (r.supervisor || "") : (r.vendedor || ""), sup: equipe ? r.cod_supervisor : null, m: {} }; mapa.set(id, l); }
        l.m[String(r.mes).slice(0, 10)] = { valor: +r.valor || 0, mix: equipe ? (+r.mix_soma || 0) : (+r.mix || 0), compras: +r.compras || 0, clientes: equipe ? (+r.clientes || 0) : ((+r.compras || 0) > 0 ? 1 : 0) };
      });
      H.linhas = [...mapa.values()]; H.equipe = equipe; H.meta = m.data; H.modoCli = !!H.cliQ && chave.startsWith("c:");
      H.mesMax = rows.reduce((a, r) => { const x = String(r.mes).slice(0, 10); return x > a ? x : a; }, "0000-00-00");
    } catch (e) { if (S.hist === H && H.chave === chave) H.erro = String(e.message || e); }
    if (S.hist !== H || H.chave !== chave) return;
    H.carregando = false;
    if (S.rota === "historico") render();
  }
  // valor de uma célula na métrica escolhida (na equipe, mix = média de produtos por cliente que comprou)
  function histVal(c, met, equipe) {
    if (!c) return 0;
    if (met === "mix") return equipe ? (c.clientes ? c.mix / c.clientes : 0) : c.mix;
    return c[met] || 0;
  }
  const histFmt = (v, met) => !v ? "" : met === "valor" ? fmtInt.format(Math.round(v)) : met === "mix" ? (Number.isInteger(v) ? String(v) : dec1(v)) : fmtInt.format(v);
  function histCsv(H, linhas, meses, ref) {
    const met = H.met, rot = HIST_MET.find((x) => x[0] === met)[1];
    const n = (v) => !v ? "0" : String(Math.round(v * 100) / 100).replace(".", ",");
    const cab = [H.equipe ? "Vendedor" : "Cliente", H.equipe ? "Supervisor" : "Código", mesRot(ref), mesRot(mesMenos(ref, 12)), "Variação %", ...meses.slice(1).map(mesRot), "12 meses", "12 meses anteriores"];
    const corpo = linhas.map((l) => [l.nome, H.equipe ? l.sub : l.id, n(l.a), n(l.b), l.b ? n((l.a / l.b - 1) * 100) : "", ...meses.slice(1).map((mm) => n(histVal(l.m[mm], met, H.equipe))), n(l.t12), n(l.t12ant)]);
    const csv = "\ufeff" + [[rot], cab, ...corpo].map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `Historico ${H.equipe ? "equipe" : "clientes"} ${rot.split(" ")[0]} ${mesRot(ref).replace("/", "-")}.csv`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function telaHistorico(t) {
    const H = S.hist = S.hist || { met: "valor", fil: "todos", ordem: "nome", busca: "", ref: null, sup: "", cliQ: "" };
    carregarHistorico();
    if (H.erro) {
      const msg = H.erro === "tabela" ? "O histórico do cliente ainda não foi criado no banco (schema_historico_cliente.sql)."
        : H.erro === "vazio" ? "O histórico ainda não recebeu dados. Ele é preenchido pelo agente do Winthor (rotina HIST)." : "Não foi possível carregar o histórico: " + H.erro;
      t.innerHTML = `<div class="vazio">${esc(msg)}<br><button class="btn sm" id="hiDeNovo" style="margin-top:10px">Tentar de novo</button></div>`;
      el("hiDeNovo").onclick = () => { S.hist = null; render(); }; return;
    }
    if (!H.linhas) { t.innerHTML = `<div class="vazio">${H.cliQ ? "Buscando o cliente…" : "Carregando o histórico…"}</div>`; return; }
    const mesHoje = hoje().slice(0, 8) + "01", topo = H.mesMax > mesHoje ? mesHoje : (H.mesMax < "2000" ? mesHoje : (H.mesMax < mesHoje ? mesHoje : H.mesMax));
    const refs = [...Array(13)].map((_, i) => mesMenos(topo, i));
    const ref = refs.includes(H.ref) ? H.ref : topo, refAnt = mesMenos(ref, 12);
    const meses = [...Array(12)].map((_, i) => mesMenos(ref, i));              // ref, ref-1, ... ref-11
    const met = H.met, eq = H.equipe, V = (l, mm) => histVal(l.m[mm], met, eq);
    const emAndamento = ref === mesHoje;
    // números por linha
    let linhas = H.linhas.map((l) => {
      const a = V(l, ref), b = V(l, refAnt);
      let t12 = 0, t12ant = 0; meses.forEach((mm) => { t12 += (l.m[mm] ? l.m[mm][met === "mix" ? "valor" : met] : 0) || 0; const ma = mesMenos(mm, 12); t12ant += (l.m[ma] ? l.m[ma][met === "mix" ? "valor" : met] : 0) || 0; });
      if (met === "mix") { const us = meses.map((mm) => V(l, mm)).filter((x) => x > 0), ua = meses.map((mm) => V(l, mesMenos(mm, 12))).filter((x) => x > 0); t12 = us.length ? us.reduce((x, y) => x + y, 0) / us.length : 0; t12ant = ua.length ? ua.reduce((x, y) => x + y, 0) / ua.length : 0; }
      return Object.assign({}, l, { a, b, dif: a - b, t12, t12ant });
    }).filter((l) => meses.some((mm) => l.m[mm]) || l.m[refAnt]).filter((l) => !eq || !H.sup || String(l.sup) === String(H.sup));
    const cont = { todos: linhas.length, queda: linhas.filter((l) => l.b > 0 && l.a > 0 && l.a < l.b).length, cresc: linhas.filter((l) => l.b > 0 && l.a > l.b).length, sem: linhas.filter((l) => l.b > 0 && l.a <= 0).length, novo: linhas.filter((l) => l.b <= 0 && l.a > 0).length };
    const filtro = { todos: () => true, queda: (l) => l.b > 0 && l.a > 0 && l.a < l.b, cresc: (l) => l.b > 0 && l.a > l.b, sem: (l) => l.b > 0 && l.a <= 0, novo: (l) => l.b <= 0 && l.a > 0 }[H.fil] || (() => true);
    const todasLinhas = linhas;
    linhas = linhas.filter(filtro);
    const ord = { nome: (x, y) => String(x.nome).localeCompare(String(y.nome), "pt-BR"), valor: (x, y) => y.a - x.a, queda: (x, y) => x.dif - y.dif, cresc: (x, y) => y.dif - x.dif, total: (x, y) => y.t12 - x.t12 }[H.ordem];
    linhas.sort((x, y) => ord(x, y) || String(x.nome).localeCompare(String(y.nome), "pt-BR"));
    // totais (sobre as linhas filtradas)
    const tot = (mm) => { let v = 0, cli = 0, mix = 0; linhas.forEach((l) => { const c = l.m[mm]; if (!c) return; v += met === "mix" ? 0 : (c[met] || 0); cli += c.clientes || 0; mix += c.mix || 0; }); return { v: met === "mix" ? (cli ? mix / cli : 0) : v, cli }; };
    const TA = tot(ref), TB = tot(refAnt), varT = TB.v ? TA.v / TB.v - 1 : null;
    const varCel = (a, b) => !b ? (a > 0 ? `<span class="tx-ok">novo</span>` : "") : `<span class="${a >= b ? "tx-ok" : "tx-bad"}">${a >= b ? "▲" : "▼"} ${Math.abs(Math.round((a / b - 1) * 100))}%</span>`;
    const cel = (l, mm) => { const v = V(l, mm), ant = V(l, mesMenos(mm, 12)); const cls = v < 0 ? "neg" : !v ? "z" : ant > 0 && v < ant * 0.9 ? "dn" : ant > 0 && v > ant * 1.1 ? "up" : ""; return `<td class="${cls}" title="${mesRot(mm)}: ${histFmt(v, met) || "0"} · ${mesRot(mesMenos(mm, 12))}: ${histFmt(ant, met) || "0"}">${histFmt(v, met) || "·"}</td>`; };
    const MAX = 400, vis = linhas.slice(0, MAX);
    const sups = new Map(); S.clientes.forEach((c) => { if (c.cod_supervisor != null) sups.set(String(c.cod_supervisor), c.supervisor || "Supervisor " + c.cod_supervisor); });
    if (eq) H.linhas.forEach((l) => { if (l.sup != null && !sups.has(String(l.sup))) sups.set(String(l.sup), l.sub || "Supervisor " + l.sup); });
    const vendSup = new Map(); S.clientes.forEach((c) => { if (c.cod_vendedor != null) vendSup.set(Number(c.cod_vendedor), String(c.cod_supervisor ?? "")); });
    const vends = vendedores().filter(([c]) => !H.sup || vendSup.get(c) === String(H.sup));
    const podeEquipe = P.role !== "vendedor";
    const barra = `<div class="histf">
        ${P.role === "admin" && sups.size > 1 ? `<label>Supervisor<select id="hiSup"><option value="">Todos</option>${[...sups.entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1]), "pt-BR")).map(([c, n]) => `<option value="${esc(c)}" ${String(H.sup) === c ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label>` : ""}
        ${podeEquipe ? `<label>Vendedor<select id="hiVend"><option value="">Todos (uma linha por vendedor)</option>${vends.map(([c, n]) => `<option value="${c}" ${String(S.sel) === String(c) ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label>` : ""}
        <label class="g">Cliente${podeEquipe ? " (em toda a equipe)" : ""}<span class="hcli"><input type="search" id="hiCli" placeholder="Nome ou código do cliente" value="${esc(H.cliQ || "")}"><button class="chip on" id="hiCliBt">Buscar</button>${H.cliQ ? `<button class="chip" id="hiCliX">✕ Limpar</button>` : ""}</span></label>
      </div>
      ${H.modoCli ? `<p class="muted" style="font-size:12.5px;margin:0 2px 8px">Resultado da busca por “${esc(H.cliQ)}”: ${linhas.length} cliente(s)${H.cortado ? " (lista cortada: refine a busca)" : ""}. O vendedor aparece embaixo do nome.</p>` : ""}`;
    const rotMet = HIST_MET.find((x) => x[0] === met)[1];
    t.innerHTML = `${barra}
      <div class="chips">${HIST_MET.map(([v, l]) => `<span class="chip ${met === v ? "on" : ""}" data-hm="${v}">${l}</span>`).join("")}
        <select id="hiRef" class="hsel" title="Mês de referência">${refs.map((r) => `<option value="${r}" ${r === ref ? "selected" : ""}>${mesRot(r)}${r === mesHoje ? " (em andamento)" : ""}</option>`).join("")}</select></div>
      <div class="tiles">
        <div class="tile"><div class="l">${mesRot(ref)}${emAndamento ? " até agora" : ""}</div><div class="v">${met === "valor" ? brl(TA.v) : histFmt(TA.v, met) || "0"}</div><div class="s">${TA.cli} ${eq ? "cliente(s) compraram" : "cliente(s) compraram"}${met === "mix" ? " · média de produtos por cliente" : ""}</div></div>
        <div class="tile"><div class="l">${mesRot(refAnt)}${emAndamento ? " (mês fechado)" : ""}</div><div class="v">${met === "valor" ? brl(TB.v) : histFmt(TB.v, met) || "0"}</div><div class="s">${TB.cli} cliente(s) compraram</div></div>
        <div class="tile"><div class="l">Variação</div><div class="v ${varT == null ? "" : varT >= 0 ? "tx-ok" : "tx-bad"}">${varT == null ? "—" : (varT >= 0 ? "▲ " : "▼ ") + Math.abs(Math.round(varT * 100)) + "%"}</div><div class="s">${emAndamento ? "o mês atual ainda está em andamento" : "mês fechado x mês fechado"}</div></div>
        <div class="tile"><div class="l">${eq ? "Vendedores" : "Clientes"}</div><div class="v">${linhas.length}</div><div class="s">${cont.queda} em queda · ${cont.cresc} em crescimento · ${cont.sem} sem compra no mês</div></div>
      </div>
      <div class="monf" style="margin-top:12px"><input type="search" id="hiBusca" placeholder="Filtrar nesta lista…" value="${esc(H.busca || "")}">
        <button class="chip" id="hiCsv">⬇ Baixar planilha</button></div>
      <div class="chips">${HIST_FIL.map(([v, l]) => `<span class="chip ${H.fil === v ? "on" : ""}" data-hf="${v}">${l} · ${cont[v]}</span>`).join("")}</div>
      <div class="chips"><span class="muted" style="font-size:12.5px;align-self:center">Ordenar:</span>${HIST_ORD.map(([v, l]) => `<span class="chip ${H.ordem === v ? "on" : ""}" data-ho="${v}">${l}</span>`).join("")}</div>
      <div class="card histtab"><table>
        <thead><tr><th class="fx">${eq ? "Vendedor" : "Cliente"}</th><th class="dq">${mesRot(ref)}</th><th class="dq">${mesRot(refAnt)}</th><th>Var.</th>${meses.slice(1).map((mm) => `<th>${mesRot(mm)}</th>`).join("")}<th class="dq">${met === "mix" ? "Média 12m" : "12 meses"}</th><th class="dq">${met === "mix" ? "Média ano ant." : "12m anteriores"}</th></tr>
        <tr class="tot"><td class="fx">Total${H.fil !== "todos" ? " (filtro)" : ""}</td><td class="dq">${histFmt(TA.v, met) || "·"}</td><td class="dq">${histFmt(TB.v, met) || "·"}</td><td>${varCel(TA.v, TB.v)}</td>${meses.slice(1).map((mm) => `<td>${histFmt(tot(mm).v, met) || "·"}</td>`).join("")}<td class="dq"></td><td class="dq"></td></tr>
        <tr class="tot2"><td class="fx">Clientes que compraram</td><td class="dq">${TA.cli || "·"}</td><td class="dq">${TB.cli || "·"}</td><td>${varCel(TA.cli, TB.cli)}</td>${meses.slice(1).map((mm) => `<td>${tot(mm).cli || "·"}</td>`).join("")}<td class="dq"></td><td class="dq"></td></tr></thead>
        <tbody>${vis.map((l) => `<tr data-hl="${l.id}" data-n="${esc(l.nome)}"><td class="fx"><b>${esc(l.nome)}</b>${eq && l.sub ? `<small>${esc(l.sub)}</small>` : !eq ? `<small>cód. ${l.id}${H.modoCli && l.sub ? " · " + esc(l.sub) : ""}</small>` : ""}</td>
          <td class="dq ${l.a < 0 ? "neg" : !l.a ? "z" : ""}">${histFmt(l.a, met) || "·"}</td><td class="dq ${!l.b ? "z" : ""}">${histFmt(l.b, met) || "·"}</td><td>${varCel(l.a, l.b)}</td>
          ${meses.slice(1).map((mm) => cel(l, mm)).join("")}<td class="dq">${histFmt(l.t12, met) || "·"}</td><td class="dq">${histFmt(l.t12ant, met) || "·"}</td></tr>`).join("")}</tbody>
      </table></div>
      ${linhas.length > MAX ? `<p class="muted" style="font-size:12.5px;margin:8px 2px">Mostrando ${MAX} de ${linhas.length}. Use a busca, os filtros ou baixe a planilha para ver todos.</p>` : ""}
      ${!linhas.length ? `<div class="vazio">Nenhum ${eq ? "vendedor" : "cliente"} neste filtro.</div>` : ""}
      <p class="muted" style="font-size:12px;margin:10px 2px">${rotMet}. As duas primeiras colunas comparam ${mesRot(ref)} com ${mesRot(refAnt)}; as seguintes voltam mês a mês. Valor = venda líquida (faturado menos devoluções), a mesma regra do Comparativo do mês. Mix = produtos diferentes comprados no mês${eq ? " (média por cliente que comprou)" : ""}. Célula verde ou vermelha: mais de 10% acima ou abaixo do mesmo mês do ano anterior; passe o dedo ou o mouse para ver os dois números. ${eq ? "Toque no vendedor para abrir os clientes dele." : "Toque no cliente para abrir a ficha."} Atualizado ${H.meta && H.meta.atualizado_em ? dm(String(H.meta.atualizado_em).slice(0, 10)) + " às " + hm(H.meta.atualizado_em) : ""}.</p>`;
    const filtrarBusca = () => { const q = semAcento(H.busca).trim(); t.querySelectorAll("tr[data-hl]").forEach((x) => { x.style.display = !q || semAcento(x.dataset.n).includes(q) || String(x.dataset.hl).includes(q) ? "" : "none"; }); };
    filtrarBusca();
    t.querySelectorAll("[data-hm]").forEach((x) => x.onclick = () => { H.met = x.dataset.hm; render(); });
    t.querySelectorAll("[data-hf]").forEach((x) => x.onclick = () => { H.fil = x.dataset.hf; render(); });
    t.querySelectorAll("[data-ho]").forEach((x) => x.onclick = () => { H.ordem = x.dataset.ho; render(); });
    el("hiRef").onchange = (e) => { H.ref = e.target.value; render(); };
    el("hiBusca").oninput = (e) => { H.busca = e.target.value; filtrarBusca(); };
    el("hiCsv").onclick = () => histCsv(H, linhas, meses, ref);
    const hs = el("hiSup"); if (hs) hs.onchange = () => { H.sup = hs.value; if (S.sel && vendSup.get(Number(S.sel)) !== String(H.sup) && H.sup) { S.sel = ""; LS.set("mc.sel", S.sel); casco(); } H.cliQ = ""; render(); };
    const hv = el("hiVend"); if (hv) hv.onchange = () => { S.sel = hv.value; LS.set("mc.sel", S.sel); H.cliQ = ""; casco(); render(); };
    const buscarCli = () => { const q = String(el("hiCli").value || "").trim(); if (q && q.length < 3 && !/^\d+$/.test(q)) { el("hiCli").focus(); el("hiCli").placeholder = "Digite pelo menos 3 letras"; el("hiCli").value = ""; return; } H.cliQ = q; H.busca = ""; H.fil = "todos"; render(); };
    el("hiCliBt").onclick = buscarCli; el("hiCli").onkeydown = (e) => { if (e.key === "Enter") buscarCli(); };
    const hx = el("hiCliX"); if (hx) hx.onclick = () => { H.cliQ = ""; render(); };
    t.querySelectorAll("tr[data-hl]").forEach((x) => x.onclick = () => {
      if (eq) { S.sel = String(x.dataset.hl); LS.set("mc.sel", S.sel); casco(); render(); } else abrirLoja(Number(x.dataset.hl));
    });
  }

  // ------------------------------------------------------------------ MONITORAMENTO DE ENTREGAS (desempenho dos motoristas)
  // Lê o resumo por motorista e por dia calculado no banco (função entregas_monitor). Só para administrador
  // ou para quem tem a rotina "monitor_entregas" marcada em Administração > Usuários.
  const MON_PER = [["hoje", "Hoje"], ["7d", "7 dias"], ["mes", "Este mês"], ["mant", "Mês passado"], ["60d", "60 dias"]];
  const MON_ORD = [["entregas", "Mais entregas"], ["media", "Média por dia"], ["ritmo", "Ritmo"], ["prazo", "No dia da saída"], ["sembaixa", "Sem baixa"], ["valor", "Valor entregue"], ["atend", "Tempo no cliente"], ["insucesso", "Adiadas/devolvidas"]];
  const MESES_C = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  const DIAS_C = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
  const tmin = (s) => s ? (+String(s).slice(0, 2)) * 60 + (+String(s).slice(3, 5)) : null;
  const mh = (m) => m == null || !isFinite(m) ? "—" : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(Math.round(m % 60)).padStart(2, "0")}`.replace(":60", ":59");
  const dec1 = (v) => (Math.round((+v || 0) * 10) / 10).toLocaleString("pt-BR");
  const diaSem = (iso) => DIAS_C[new Date(iso + "T12:00:00").getDay()];
  function monFaixa(p) {
    const h = hoje(), ini = h.slice(0, 8) + "01";
    if (p === "hoje") return [h, h];
    if (p === "7d") return [C.addDias(h, -6), h];
    if (p === "60d") return [C.addDias(h, -59), h];
    if (p === "mant") { const fim = C.addDias(ini, -1); return [fim.slice(0, 8) + "01", fim]; }
    return [ini, h];
  }
  const monErro = (m) => /does not exist|schema cache|Could not find/i.test(m) ? "O monitoramento de entregas ainda não foi criado no banco (schema_monitor_entregas.sql)."
    : /Sem permiss/i.test(m) ? "Seu usuário não tem a rotina de monitoramento de entregas liberada." : m;
  // período de comparação: o mesmo tamanho, logo antes (mês: do dia 1 até o mesmo dia do mês anterior; hoje: mesmo dia da semana passada)
  function monAnterior(p, ini, fim) {
    if (p === "hoje") return [C.addDias(ini, -7), C.addDias(ini, -7)];
    if (p === "7d") return [C.addDias(ini, -7), C.addDias(ini, -1)];
    if (p === "60d") return [C.addDias(ini, -60), C.addDias(ini, -1)];
    const ultimo = C.addDias(ini, -1), pIni = ultimo.slice(0, 8) + "01";
    if (p === "mant") return [pIni, ultimo];
    const mesmoDia = pIni.slice(0, 8) + fim.slice(8);
    return [pIni, mesmoDia > ultimo ? ultimo : mesmoDia];
  }
  async function monBuscar(ini, fim, fn = "entregas_monitor") {
    const out = [];
    for (let de = 0; de < 20000; de += 1000) {
      const { data, error } = await sb.rpc(fn, { p_ini: ini, p_fim: fim }).range(de, de + 999);
      if (error) throw error;
      out.push(...(data || [])); if (!data || data.length < 1000) break;
    }
    return out;
  }
  async function monCarregar() {
    const m = S.mon, [ini, fim] = monFaixa(m.periodo), [pIni, pFim] = monAnterior(m.periodo, ini, fim), chave = ini + "|" + fim;
    if (m.chave === chave && (m.dados || m.carregando || m.erro)) return;
    m.chave = chave; m.carregando = true; m.erro = null; m.dados = null; m.ant = null; m.ev = null; m.evAnt = null; m.prob = false; m.probRows = null;
    let dados, erro;
    try { dados = await monBuscar(ini, fim); } catch (e) { erro = e; }
    if (S.mon !== m || m.chave !== chave) return;
    m.carregando = false;
    if (erro) m.erro = monErro(String(erro.message || erro)); else m.dados = dados;
    if (S.rota === "motoristas") render();
    if (erro) return;
    try { const ant = await monBuscar(pIni, pFim); if (S.mon === m && m.chave === chave) { m.ant = ant; if (S.rota === "motoristas") render(); } } catch (_) { /* sem comparação */ }
    // eventos do aplicativo do motorista (parte 2). Se o banco ainda não tem as funções, a tela segue sem esse bloco.
    try { const ev = await monBuscar(ini, fim, "entregas_monitor_eventos"); if (S.mon === m && m.chave === chave) { m.ev = ev; if (S.rota === "motoristas") render(); } } catch (_) { m.ev = null; }
    try { const evAnt = await monBuscar(pIni, pFim, "entregas_monitor_eventos"); if (S.mon === m && m.chave === chave) { m.evAnt = evAnt; if (S.rota === "motoristas") render(); } } catch (_) { m.evAnt = null; }
  }
  // Soma as linhas de eventos (motorista x dia)
  function monResumoEv(rows) {
    const k = ["app_entregas", "app_clientes", "atend_seg", "atend_n", "desloc_seg", "desloc_n", "valor", "peso", "adiadas", "devolvidas", "parciais", "gps_n", "fora_n", "ordem_n", "ordem_ok", "romaneios", "km", "km_plano", "jornada_seg", "jornada_n", "peso_carga", "capacidade"];
    const r = {}; k.forEach((c) => r[c] = 0); let somaSaida = 0, nSaida = 0;
    (rows || []).forEach((x) => { k.forEach((c) => r[c] += +x[c] || 0); const s = tmin(x.saida_min); if (s != null) { somaSaida += s; nSaida++; } });
    r.atend = r.atend_n ? r.atend_seg / r.atend_n / 60 : null;           // minutos no cliente
    r.desloc = r.desloc_n ? r.desloc_seg / r.desloc_n / 60 : null;       // minutos entre clientes
    r.insucesso = r.adiadas + r.devolvidas;
    r.pInsucesso = r.app_entregas + r.insucesso ? r.insucesso / (r.app_entregas + r.insucesso) : null;
    r.pLocal = r.gps_n ? 1 - r.fora_n / r.gps_n : null;
    r.pOrdem = r.ordem_n >= 5 ? r.ordem_ok / r.ordem_n : null;
    r.kmEnt = r.km && r.app_entregas ? r.km / r.app_entregas : null;
    r.pKm = r.km && r.km_plano ? r.km / r.km_plano : null;
    r.ocup = r.capacidade ? r.peso_carga / r.capacidade : null;
    r.jornada = r.jornada_n ? r.jornada_seg / r.jornada_n / 3600 : null;
    r.saida = nSaida ? somaSaida / nSaida : null;
    r.tem = !!(r.app_entregas || r.insucesso || r.romaneios);
    return r;
  }
  const minTxt = (v) => v == null ? "—" : v >= 90 ? `${dec1(v / 60)} h` : `${Math.round(v)} min`;
  const kgTxt = (v) => !v ? "—" : v >= 1000 ? `${dec1(v / 1000)} t` : `${fmtInt.format(Math.round(v))} kg`;
  // Bloco "Aplicativo do motorista": indicadores que vêm dos eventos do Fusion
  function monBlocoEv(E, A, r, escopo) {
    if (!E || !E.tem) return "";
    A = A && A.tem ? A : {};
    const uso = r.saidas ? r.saidasEnt / r.saidas : null;
    return `<div class="ap-h">Aplicativo do motorista <span class="muted">eventos do Fusion: chegada, entrega, adiamento, devolução, hodômetro</span></div>
      <div class="tiles">
        <div class="tile"><div class="l">📱 Uso do aplicativo</div><div class="v"><span class="${monCor(uso, 0.9, 0.7)}">${uso == null ? "—" : pct(uso)}</span></div><div class="s">${fmtInt.format(r.saidasEnt)} de ${fmtInt.format(r.saidas)} entregas que saíram tiveram baixa</div></div>
        <div class="tile"><div class="l">⏳ Tempo no cliente</div><div class="v">${minTxt(E.atend)}${monDelta(E.atend, A.atend, "inv")}</div><div class="s">da chegada até a entrega realizada · ${fmtInt.format(E.atend_n)} clientes medidos</div></div>
        <div class="tile"><div class="l">🚗 Entre um cliente e outro</div><div class="v">${minTxt(E.desloc)}${monDelta(E.desloc, A.desloc, "inv")}</div><div class="s">da entrega realizada até a chegada no próximo</div></div>
        <div class="tile"><div class="l">💰 Valor entregue</div><div class="v">${brl(E.valor)}${monDelta(E.valor, A.valor)}</div><div class="s">${kgTxt(E.peso)}${E.app_entregas ? ` · ${brl(E.valor / E.app_entregas)} por entrega` : ""}</div></div>
        <div class="tile" data-prob="1"><div class="l">↩ Adiadas e devolvidas</div><div class="v"><span class="${E.insucesso ? "tx-bad" : "tx-ok"}">${E.insucesso}</span><small>${E.pInsucesso == null ? "" : " · " + dec1(E.pInsucesso * 100) + "%"}</small>${monDelta(E.insucesso, A.insucesso, "inv")}</div><div class="s">${E.adiadas} adiada(s) · ${E.devolvidas} devolvida(s)${E.parciais ? ` (${E.parciais} parcial)` : ""} · toque para ver</div></div>
        <div class="tile"><div class="l">📍 Baixa no local do cliente</div><div class="v"><span class="${monCor(E.pLocal, 0.9, 0.75)}">${E.pLocal == null ? "—" : pct(E.pLocal)}</span>${monDelta(E.pLocal, A.pLocal, "pp")}</div><div class="s">${E.fora_n} de ${E.gps_n} baixas a mais de 300 m do endereço</div></div>
        <div class="tile"><div class="l">🛣 Km rodado</div><div class="v">${E.km ? fmtInt.format(Math.round(E.km)) : "—"}<small>${E.km ? " km" : ""}</small>${monDelta(E.km, A.km, "inv")}</div><div class="s">${E.km ? `${E.kmEnt ? dec1(E.kmEnt) + " km por entrega · " : ""}${E.pKm ? `planejado ${fmtInt.format(Math.round(E.km_plano))} km (${pct(E.pKm)})` : ""}` : "hodômetro não informado no início e no fim do romaneio"}</div></div>
        <div class="tile"><div class="l">🕐 Jornada na rua</div><div class="v">${E.jornada == null ? "—" : dec1(E.jornada)}<small>${E.jornada == null ? "" : " h"}</small>${monDelta(E.jornada, A.jornada, "inv")}</div><div class="s">${E.saida == null ? "" : `saída média às ${mh(E.saida)} · `}${E.romaneios} romaneio(s)${E.ocup ? ` · veículo com ${pct(E.ocup)} da capacidade` : ""}${E.pOrdem == null ? "" : ` · ${pct(E.pOrdem)} na ordem do roteiro`}</div></div>
      </div>
      ${escopo.prob ? monProbHtml(escopo) : ""}`;
  }
  // Produtividade e devoluções por dia da semana: mostra quais dias são mais críticos
  const DIAS_L = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
  function monSemana(base, evBase, m) {
    const linhas = [1, 2, 3, 4, 5, 6, 0].map((d) => {
      const rows = base.filter((x) => monDow(x.dia) === d), r = monResumo(rows), e = monResumoEv((evBase || []).filter((x) => monDow(x.dia) === d));
      const datas = new Set(rows.filter((x) => x.entregas > 0).map((x) => x.dia)).size;
      const pSem = r.saidas ? r.abertas / r.saidas : null;
      return { d, r, e, datas, porData: datas ? r.entregas / datas : 0, pSem };
    }).filter((l) => l.r.entregas || l.r.saidas || l.e.insucesso);
    if (linhas.length < 2) return "";
    const comEnt = linhas.filter((l) => l.r.entregas && l.datas), temEv = !!evBase && linhas.some((l) => l.e.tem);
    const mx = (f) => Math.max(0, ...linhas.filter((l) => l.datas >= 3 || linhas.every((x) => x.datas < 3)).map(f)), mxMedia = mx((l) => l.r.media), mxIns = mx((l) => l.e.pInsucesso || 0), mxSem = mx((l) => l.pSem || 0);
    const pior = (f, menor) => { const c = comEnt.filter((l) => f(l) != null && l.datas >= 3); if (c.length < 2) return null; return c.reduce((a, b) => (menor ? f(b) < f(a) : f(b) > f(a)) ? b : a).d; };
    const piorProd = pior((l) => l.r.media, true), melhorProd = pior((l) => l.r.media, false);
    const cIns = linhas.filter((l) => l.datas >= 3 && l.e.app_entregas + l.e.insucesso >= 20 && l.e.insucesso), piorIns = cIns.length ? cIns.reduce((a, b) => b.e.pInsucesso > a.e.pInsucesso ? b : a).d : null;
    const cSem = linhas.filter((l) => l.datas >= 3 && l.r.saidas >= 20 && l.r.abertas), piorSem = cSem.length ? cSem.reduce((a, b) => b.pSem > a.pSem ? b : a).d : null;
    const barra = (v, max, cls) => `<span class="sbar"><i class="${cls}" style="width:${max ? Math.min(100, Math.max(2, Math.round(v / max * 100))) : 0}%"></i></span>`;
    const resumo = [melhorProd != null && melhorProd !== piorProd ? `<b>${DIAS_L[melhorProd]}</b> é o dia mais produtivo e <b class="tx-bad">${DIAS_L[piorProd]}</b> o menos (entregas por motorista)` : "",
      piorIns != null ? `<b class="tx-bad">${DIAS_L[piorIns]}</b> tem a maior taxa de adiamento e devolução` : "", piorSem != null ? `<b class="tx-bad">${DIAS_L[piorSem]}</b> é o dia em que mais entregas saem e ficam sem baixa` : ""].filter(Boolean).join(" · ");
    return `<div class="ap-h">Por dia da semana <span class="muted">toque no dia para filtrar a tela</span></div>
      ${resumo ? `<p class="muted" style="font-size:13px;margin:0 2px 8px">${resumo}.</p>` : ""}
      <div class="card semtab"><table>
        <tr><th>Dia</th><th title="quantas datas desse dia da semana tiveram entrega no período">Datas</th><th>Entregas por data</th><th>Por motorista</th><th>Clientes/hora</th>${temEv ? `<th>Valor por data</th><th>Adiadas</th><th>Devolvidas</th><th>% adiada ou devolvida</th>` : ""}<th>% sem baixa</th></tr>
        ${linhas.map((l) => `<tr data-fd="${l.d}" class="${m.fDow.includes(l.d) ? "on" : ""}">
          <td><b>${DIAS_L[l.d]}</b></td><td>${l.datas}</td><td>${dec1(l.porData)}</td>
          <td class="${l.d === piorProd ? "tx-bad" : l.d === melhorProd ? "tx-ok" : ""}">${barra(l.r.media, mxMedia, "b1")}<b>${dec1(l.r.media)}</b></td>
          <td>${l.r.ritmo ? dec1(l.r.ritmo) : "—"}</td>
          ${temEv ? `<td>${l.datas && l.e.valor ? brl(l.e.valor / l.datas) : "—"}</td><td>${l.e.adiadas || "—"}</td><td>${l.e.devolvidas || "—"}</td>
          <td class="${l.d === piorIns ? "tx-bad" : ""}">${l.e.pInsucesso == null ? "—" : barra(l.e.pInsucesso, mxIns, "b2") + `<b>${dec1(l.e.pInsucesso * 100)}%</b>`}</td>` : ""}
          <td class="${l.d === piorSem ? "tx-bad" : ""}">${l.pSem == null ? "—" : barra(l.pSem, mxSem, "b3") + `<b>${pct(l.pSem)}</b>`}</td></tr>`).join("")}
      </table></div>
      <p class="muted" style="font-size:12px;margin:6px 2px 0">Entregas, clientes/hora e valor contam pelo dia da baixa; adiadas e devolvidas pelo dia do registro; % sem baixa pelo dia da saída (inclui as de hoje e de ontem ainda em andamento). “Por motorista” = entregas ÷ dias de trabalho de cada motorista.</p>`;
  }
  async function monAbrirProb(mot) {
    const m = S.mon; m.prob = !m.prob; m.probRows = null; m.probErro = null; render();
    if (!m.prob) return;
    const [ini, fim] = monFaixa(m.periodo), chave = m.chave; let data, error;
    try { ({ data, error } = await sb.rpc("entregas_monitor_eventos_dia", { p_motorista: mot || null, p_ini: ini, p_fim: fim, p_so_problema: true })); } catch (e) { error = e; }
    if (S.mon !== m || m.chave !== chave || !m.prob) return;
    if (error) m.probErro = monErro(String(error.message || error)); else m.probRows = data || [];
    if (S.rota === "motoristas") render();
  }
  function monProbHtml(m) {
    if (m.probErro) return `<div class="msg err">${esc(m.probErro)}</div>`;
    if (!m.probRows) return `<div class="vazio">Buscando adiamentos e devoluções…</div>`;
    const passa = monPassa(m, !!m.mot), rows = m.probRows.filter((e) => passa({ motorista: e.motorista, dia: e.dia, veiculos: e.placa }));
    const porMotivo = new Map(); rows.forEach((e) => { const k = (e.devolvida_em ? "Devolução" : "Adiamento") + (e.motivo_id ? " · motivo " + e.motivo_id : ""); porMotivo.set(k, (porMotivo.get(k) || 0) + 1); });
    return `<div class="ap-h">Adiadas e devolvidas <span class="muted">${rows.length} no período</span></div>
      <div class="chips wrap" style="margin-bottom:6px">${[...porMotivo.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `<span class="chip">${esc(k)} · ${n}</span>`).join("")}</div>
      <div class="lst">${rows.slice(0, 150).map((e) => `<div class="it"><div class="st ${e.devolvida_em ? "bad" : "warn"}">${e.devolvida_em ? "↩" : "⏸"}</div><div class="bd"${e.codcli ? ` data-cli="${e.codcli}"` : ""}>
        <div class="t">${esc(e.cliente || (e.codcli ? "Cliente " + e.codcli : "Pedido " + e.numped))}</div>
        <div class="d">${[dm(e.dia) + " " + hm(e.devolvida_em || e.adiada_em), e.devolvida_em ? (e.devol_parcial ? "devolução parcial" : "cliente devolveu") : "entrega adiada", e.motivo_id ? "motivo " + e.motivo_id : "", e.valor ? brl(e.valor) : "", "pedido " + esc(e.numped), m.mot ? "" : esc(e.motorista || "")].filter(Boolean).join(" · ")}</div>
        ${e.obs ? `<div class="d">“${esc(e.obs)}”</div>` : ""}${e.realizada_em ? `<div class="d" style="color:var(--ok)">entregue depois, em ${dm(e.dia)} às ${hm(e.realizada_em)}</div>` : ""}</div></div>`).join("") || `<div class="vazio">Nenhum adiamento ou devolução no período.</div>`}</div>`;
  }
  // variação contra o período anterior. modo: "" = % (maior é melhor), "inv" = % (menor é melhor), "pp" = pontos percentuais
  const monDelta = (a, b, modo) => {
    if (a == null || b == null || (modo !== "pp" && !b)) return "";
    const d = modo === "pp" ? (a - b) * 100 : (a / b - 1) * 100; if (!isFinite(d)) return "";
    const igual = Math.abs(d) < 0.5, bom = modo === "inv" ? d < 0 : d > 0;
    return ` <span class="dlt ${igual ? "" : bom ? "up" : "dn"}">${igual ? "=" : d > 0 ? "▲" : "▼"} ${Math.abs(Math.round(d))}${modo === "pp" ? " p.p." : "%"}</span>`;
  };
  const monCor = (v, ok, warn) => v == null ? "" : v >= ok ? "tx-ok" : v >= warn ? "tx-warn" : "tx-bad";
  const monDow = (iso) => new Date(iso + "T12:00:00").getDay();
  const monPassa = (m, semMot) => (x) => (semMot || !m.fMot.length || m.fMot.includes(x.motorista)) && (!m.fVeic || String(x.veiculos || "").split(",").some((v) => v.trim() === m.fVeic)) && (!m.fDow.length || m.fDow.includes(monDow(x.dia)));
  // Soma as linhas (motorista x dia) de um grupo
  function monResumo(rows) {
    const h3 = C.addDias(hoje(), -3);
    const r = { entregas: 0, paradas: 0, dias: 0, canhotos: 0, mesmo: 0, diasSoma: 0, lote: 0, saidas: 0, saidasEnt: 0, abertas: 0, semBaixa: 0, problema: 0, horas: 0, paradasH: 0, somaIni: 0, somaFim: 0, veic: new Set() };
    const diasCom = new Set();
    rows.forEach((x) => {
      r.entregas += x.entregas; r.paradas += x.paradas; r.canhotos += x.canhotos; r.mesmo += x.mesmo_dia; r.diasSoma += x.dias_soma; r.lote += x.lote;
      r.saidas += x.saidas; r.saidasEnt += x.saidas_entregues; r.abertas += x.saidas_abertas; r.problema += x.saidas_problema; if (x.dia <= h3) r.semBaixa += x.saidas_abertas;
      String(x.veiculos || "").split(",").map((v) => v.trim()).filter(Boolean).forEach((v) => r.veic.add(v));
      if (x.entregas > 0) {
        r.dias++; diasCom.add(x.dia);
        const a = tmin(x.primeira), b = tmin(x.ultima); r.somaIni += a; r.somaFim += b;
        if (x.paradas >= 3 && b - a >= 60) { r.horas += (b - a) / 60; r.paradasH += x.paradas - 1; }
      }
    });
    r.diasCalendario = diasCom.size;
    r.media = r.dias ? r.entregas / r.dias : 0;          // entregas por dia trabalhado
    r.mediaParadas = r.dias ? r.paradas / r.dias : 0;
    r.ritmo = r.horas >= 1 ? r.paradasH / r.horas : null; // clientes por hora, entre a primeira e a última baixa
    r.minParada = r.ritmo ? 60 / r.ritmo : null;
    r.ini = r.dias ? r.somaIni / r.dias : null; r.fim = r.dias ? r.somaFim / r.dias : null;
    r.pMesmo = r.entregas ? r.mesmo / r.entregas : null;
    r.prazo = r.entregas ? r.diasSoma / r.entregas : null;
    r.pCanhoto = r.entregas ? r.canhotos / r.entregas : null;
    r.pLote = r.paradas ? r.lote / r.paradas : null;
    return r;
  }
  const monRitmoTxt = (r) => r.ritmo ? `${dec1(r.ritmo)} clientes/hora` : "—";
  const monAvisoLote = (r) => r.pLote != null && r.pLote >= 0.4 && r.paradas >= 10;
  function monBarras(rows, ini, fim) {
    const porDia = new Map(); rows.forEach((x) => porDia.set(x.dia, (porDia.get(x.dia) || 0) + x.entregas));
    const dias = []; for (let d = ini; d <= fim && dias.length < 70; d = C.addDias(d, 1)) dias.push(d);
    if (dias.length < 2) return "";
    const max = Math.max(1, ...dias.map((d) => porDia.get(d) || 0));
    return `<div class="ap-h">Entregas por dia <span class="muted">pela data da baixa</span></div>
      <div class="card monbar">${dias.map((d) => { const v = porDia.get(d) || 0; return `<div class="b" title="${dm(d)} (${diaSem(d)}): ${v} entregas"><i style="height:${Math.round(v / max * 100)}%"></i>${dias.length <= 31 ? `<u>${d.slice(8)}</u>` : ""}</div>`; }).join("")}</div>`;
  }
  function monCsv(linhas, ini, fim, evDe) {
    const cab = ["Motorista", "Entregas", "Clientes atendidos", "Dias com entrega", "Entregas por dia", "Clientes por dia", "Clientes por hora", "Primeira entrega (média)", "Última entrega (média)", "% no dia da saída", "Dias até a entrega (média)", "% com canhoto", "Saíram no período", "Sem baixa há 3+ dias", "Ocorrência/devolução", "% baixas em sequência", "Min. no cliente", "Min. entre clientes", "Valor entregue (R$)", "Peso entregue (kg)", "Adiadas", "Devolvidas", "% baixa no local", "Km rodado", "Km planejado", "Jornada média (h)"];
    const n = (v, c = 1) => v == null ? "" : String(Math.round(v * 10 ** c) / 10 ** c).replace(".", ",");
    const corpo = linhas.map(({ nome, r }) => [nome, r.entregas, r.paradas, r.dias, n(r.media), n(r.mediaParadas), n(r.ritmo), mh(r.ini), mh(r.fim), r.pMesmo == null ? "" : n(r.pMesmo * 100, 0), n(r.prazo), r.pCanhoto == null ? "" : n(r.pCanhoto * 100, 0), r.saidas, r.semBaixa, r.problema, r.pLote == null ? "" : n(r.pLote * 100, 0), ...(() => { const e = evDe ? evDe(nome) : null; return e && e.tem ? [n(e.atend), n(e.desloc), n(e.valor, 2), n(e.peso), e.adiadas, e.devolvidas, e.pLocal == null ? "" : n(e.pLocal * 100, 0), n(e.km, 0), n(e.km_plano, 0), n(e.jornada)] : ["", "", "", "", "", "", "", "", "", ""]; })()]);
    const csv = "﻿" + [cab, ...corpo].map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `Entregas por motorista ${dm(ini).replace("/", "-")} a ${dm(fim).replace("/", "-")}.csv`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  async function monAbrirDia(mot, dia) {
    const m = S.mon; m.dia = m.dia === dia ? null : dia; m.diaRows = null; m.diaErro = null; render();
    if (!m.dia) return;
    let data, error;
    try { ({ data, error } = await sb.rpc("entregas_monitor_dia", { p_motorista: mot, p_dia: dia })); } catch (e) { error = e; }
    if (S.mon !== m || m.dia !== dia || m.mot !== mot) return;
    if (error) m.diaErro = monErro(String(error.message || error)); else m.diaRows = data || [];
    m.diaEv = new Map();
    if (S.rota === "motoristas") render();
    try {
      const r = await sb.rpc("entregas_monitor_eventos_dia", { p_motorista: mot, p_ini: dia, p_fim: dia, p_so_problema: false });
      if (S.mon === m && m.dia === dia && m.mot === mot && r.data) { r.data.forEach((e) => m.diaEv.set(String(e.numped), e)); if (S.rota === "motoristas") render(); }
    } catch (_) { /* sem eventos */ }
  }
  function monEvLinha(v) {
    if (!v) return "";
    const at = v.chegada_em && v.realizada_em ? Math.round((new Date(v.realizada_em) - new Date(v.chegada_em)) / 60000) : null;
    const p = [v.chegada_em ? "chegou " + hm(v.chegada_em) : "", at != null && at >= 0 && at <= 240 ? `${at} min no cliente` : "", v.valor ? brl(v.valor) : "", v.peso ? kgTxt(+v.peso) : "",
      v.dist_m != null ? (v.dist_m > 300 ? `<span class="tx-bad">baixa a ${v.dist_m >= 1000 ? dec1(v.dist_m / 1000) + " km" : v.dist_m + " m"} do endereço</span>` : "baixa no local") : "",
      v.adiada_em ? `<span class="tx-warn">adiada ${hm(v.adiada_em)}${v.motivo_id ? " · motivo " + v.motivo_id : ""}</span>` : "", v.devolvida_em ? `<span class="tx-bad">${v.devol_parcial ? "devolução parcial" : "cliente devolveu"} ${hm(v.devolvida_em)}${v.motivo_id ? " · motivo " + v.motivo_id : ""}</span>` : ""].filter(Boolean);
    return (p.length ? `<div class="d">📱 ${p.join(" · ")}</div>` : "") + (v.obs ? `<div class="d">“${esc(v.obs)}”</div>` : "");
  }
  function monDiaHtml(m) {
    if (m.diaErro) return `<div class="msg err">${esc(m.diaErro)}</div>`;
    if (!m.diaRows) return `<div class="vazio">Buscando as entregas do dia…</div>`;
    if (!m.diaRows.length) return `<div class="vazio">As entregas deste dia já saíram da base de detalhe (ficam cerca de 60 dias). O resumo continua guardado.</div>`;
    let ant = null;
    return m.diaRows.map((e) => {
      const t = e.hora ? new Date(e.hora).getTime() : null, gap = t != null && ant != null ? Math.round((t - ant) / 60000) : null; if (t != null) ant = t;
      const ok = e.status === "entregue";
      return `<div class="it sub"><div class="st ${ok ? "ok" : e.status === "em_rota" || e.status === "pendente" ? "warn" : "bad"}">${ok ? "✔" : e.status === "em_rota" || e.status === "pendente" ? "…" : "!"}</div><div class="bd">
        <div class="t">${e.hora ? hm(e.hora) + " · " : ""}${esc(e.cliente || (e.codcli ? "Cliente " + e.codcli : "Pedido " + (e.numped || "")))}</div>
        <div class="d">${[e.numped ? "pedido " + e.numped : "", e.carga ? "carga " + esc(e.carga) : "", e.saiu_em ? "saiu " + dm(e.saiu_em) : "", ok ? (gap == null ? "" : gap < 2 ? "junto com a anterior" : `${gap} min depois da anterior`) : (e.ocorrencia ? esc(e.ocorrencia) : "sem baixa")].filter(Boolean).join(" · ")}</div>
        ${monEvLinha(m.diaEv && m.diaEv.get(String(e.numped)))}
        ${e.comprovante ? `<div class="acts"><a class="chip" href="${esc(e.comprovante)}" target="_blank" rel="noopener">📄 Ver canhoto</a></div>` : ""}</div></div>`;
    }).join("");
  }
  // ---- Mapa do dia: última posição conhecida de cada motorista (local da última baixa no aplicativo), o trajeto do dia
  // e as entregas que ainda faltam (endereço do cliente). Não é rastreamento ao vivo: a posição só muda quando o motorista registra algo.
  const LEAFLET_JS = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js", LEAFLET_CSS = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css";
  const MAPA_CORES = ["#7a1f2b", "#1f6feb", "#1a7f37", "#b35900", "#8250df", "#0e7490", "#be185d", "#4d7c0f", "#9a3412", "#334155", "#a16207", "#0f766e", "#6d28d9", "#b91c1c", "#0369a1", "#15803d"];
  const geoOk = (a, o) => a != null && o != null && +a > -35 && +a < 6 && +o > -75 && +o < -30;
  const haTxt = (min) => min < 1 ? "agora" : min < 60 ? `há ${Math.round(min)} min` : `há ${Math.floor(min / 60)} h ${String(Math.round(min % 60)).padStart(2, "0")}`;
  async function mapaBuscar(dia) {
    const [ev, pend] = await Promise.all([
      sb.rpc("entregas_monitor_eventos_dia", { p_motorista: null, p_ini: dia, p_fim: dia, p_so_problema: false }),
      dia === hoje() ? sb.from("entregas").select("chave,numped,cliente,codcli,motorista,lat,lng,data_ref").eq("status", "em_rota").gte("data_ref", C.addDias(dia, -1)).lte("data_ref", dia).limit(1000) : Promise.resolve({ data: [] })
    ]);
    if (ev.error) throw new Error(monErro(String(ev.error.message)));
    return { ev: ev.data || [], pend: pend.error ? [] : (pend.data || []) };
  }
  // organiza por motorista: pontos do dia em ordem de horário, última posição e entregas que faltam
  function mapaMontar(dados, dia) {
    const mots = new Map(), feitos = new Set();
    const g = (nome) => { const n = nome || "(sem motorista)"; if (!mots.has(n)) mots.set(n, { nome: n, pts: [], pend: [], entregues: 0, problemas: 0 }); return mots.get(n); };
    dados.ev.forEach((e) => {
      const em = e.realizada_em || e.devolvida_em || e.adiada_em || e.chegada_em; if (!em) return;
      const m = g(e.motorista), tipo = e.realizada_em ? "ok" : e.devolvida_em ? "dev" : e.adiada_em ? "adi" : "cheg";
      if (tipo === "ok") { m.entregues++; feitos.add(String(e.numped)); } else if (tipo !== "cheg") { m.problemas++; feitos.add(String(e.numped)); }
      if (geoOk(e.lat, e.lng)) m.pts.push({ lat: +e.lat, lng: +e.lng, em, tipo, cliente: e.cliente || (e.codcli ? "Cliente " + e.codcli : "Pedido " + e.numped), numped: e.numped, valor: e.valor });
      if (!m.ult || em > m.ult) m.ult = em;
    });
    const vistos = new Set();
    dados.pend.forEach((p) => {
      const ped = String(p.numped || p.chave); if (feitos.has(ped) || vistos.has(ped) || !geoOk(p.lat, p.lng)) return; vistos.add(ped);
      g(String(p.motorista || "").trim()).pend.push({ lat: +p.lat, lng: +p.lng, cliente: p.cliente || (p.codcli ? "Cliente " + p.codcli : "Pedido " + ped), numped: ped, saiu: p.data_ref });
    });
    const agora = Date.now(), ehHoje = dia === hoje();
    const lista = [...mots.values()].map((m) => {
      m.pts.sort((a, b) => String(a.em).localeCompare(String(b.em)));
      m.pos = m.pts.length ? m.pts[m.pts.length - 1] : null;
      m.min = m.ult ? (agora - new Date(m.ult).getTime()) / 60000 : null;
      m.parado = ehHoje && m.min != null && m.min > 120 && m.pend.length > 0;
      return m;
    }).sort((a, b) => (b.pos ? 1 : 0) - (a.pos ? 1 : 0) || String(b.ult || "").localeCompare(String(a.ult || "")) || a.nome.localeCompare(b.nome, "pt-BR"));
    lista.forEach((m, i) => { m.cor = MAPA_CORES[i % MAPA_CORES.length]; });
    return lista;
  }
  function mapaDesenhar(m) {
    const L = window.L, M = m.mapaObj; if (!L || !M || !m.mapaLista) return;
    M.camada.clearLayers();
    const visiveis = m.mapaLista.filter((x) => !m.mapaMot || x.nome === m.mapaMot), limites = [];
    visiveis.forEach((x) => {
      if (m.mapaPend !== false) x.pend.forEach((p) => { limites.push([p.lat, p.lng]);
        L.circleMarker([p.lat, p.lng], { radius: 6, color: x.cor, weight: 2, fillColor: "#fff", fillOpacity: 1 }).bindPopup(`<b>${esc(p.cliente)}</b><br>a entregar · pedido ${esc(p.numped)}<br>${esc(x.nome)}${p.saiu ? "<br>saiu em " + dm(p.saiu) : ""}`).addTo(M.camada); });
      if (x.pts.length > 1) L.polyline(x.pts.map((p) => [p.lat, p.lng]), { color: x.cor, weight: 3, opacity: 0.55 }).addTo(M.camada);
      x.pts.forEach((p, i) => { limites.push([p.lat, p.lng]);
        const rot = p.tipo === "ok" ? "entregue" : p.tipo === "dev" ? "devolvida" : p.tipo === "adi" ? "adiada" : "chegou";
        L.circleMarker([p.lat, p.lng], { radius: 6, color: "#fff", weight: 1.5, fillColor: p.tipo === "ok" || p.tipo === "cheg" ? x.cor : "#d1242f", fillOpacity: 0.95 })
          .bindPopup(`<b>${i + 1}. ${esc(p.cliente)}</b><br>${rot} às ${hm(p.em)}${p.valor ? " · " + brl(p.valor) : ""}<br>${esc(x.nome)} · pedido ${esc(p.numped)}`).addTo(M.camada); });
      if (x.pos) L.marker([x.pos.lat, x.pos.lng], { zIndexOffset: 1000, icon: L.divIcon({ className: "", iconSize: null, html: `<div class="mappin${x.parado ? " parado" : ""}" style="--c:${x.cor}">🚚 ${esc(x.nome.split(" ").slice(0, 2).join(" "))}<small>${hm(x.ult)}</small></div>` }) })
        .bindPopup(`<b>${esc(x.nome)}</b><br>última baixa às ${hm(x.ult)}${x.min != null && m.mapaDiaSel === hoje() ? " (" + haTxt(x.min) + ")" : ""}<br>${esc(x.pos.cliente)}<br>${x.entregues} entregue(s) · ${x.pend.length} a entregar`).addTo(M.camada);
    });
    if (limites.length && (m.mapaAjustar || !M.ajustado)) { M.mapa.fitBounds(limites, { padding: [40, 40], maxZoom: 15 }); M.ajustado = true; m.mapaAjustar = false; }
  }
  async function mapaAtualizar(m, t, silencioso) {
    const dia = m.mapaDiaSel;
    try {
      const dados = await mapaBuscar(dia);
      if (S.mon !== m || !m.mapa || m.mapaDiaSel !== dia) return;
      m.mapaLista = mapaMontar(dados, dia); m.mapaErro = null; m.mapaEm = Date.now();
    } catch (e) { if (S.mon !== m || !m.mapa) return; m.mapaErro = String(e.message || e); }
    if (S.rota !== "motoristas") return;
    mapaLista(m, t); mapaDesenhar(m);
  }
  function mapaLista(m, t) {
    const box = t.querySelector("#mapaLista"); if (!box) return;
    if (m.mapaErro) { box.innerHTML = `<div class="msg err">${esc(m.mapaErro)}</div>`; return; }
    if (!m.mapaLista) { box.innerHTML = `<div class="vazio">Buscando as posições…</div>`; return; }
    const ehHoje = m.mapaDiaSel === hoje(), com = m.mapaLista.filter((x) => x.pos), sem = m.mapaLista.filter((x) => !x.pos && x.pend.length);
    const inf = t.querySelector("#mapaInfo"); if (inf) inf.textContent = `${com.length} motorista(s) com posição · ${m.mapaLista.reduce((s, x) => s + x.entregues, 0)} entregas feitas · ${m.mapaLista.reduce((s, x) => s + x.pend.length, 0)} a entregar${m.mapaEm ? " · atualizado às " + hm(m.mapaEm) : ""}`;
    box.innerHTML = (com.length ? com.map((x) => `<div class="it ${m.mapaMot === x.nome ? "sel" : ""}" data-mm="${esc(x.nome)}"><div class="st" style="background:${x.cor};color:#fff">🚚</div><div class="bd">
        <div class="t">${esc(x.nome)}</div>
        <div class="d">última baixa ${hm(x.ult)}${ehHoje && x.min != null ? ` (${haTxt(x.min)})` : ""} · ${x.entregues} entregue(s) · ${x.pend.length} a entregar${x.problemas ? ` · <span class="tx-bad">${x.problemas} adiada(s)/devolvida(s)</span>` : ""}</div>
        ${x.parado ? `<div class="d tx-bad">⚠ sem registrar nada há mais de 2 horas, com entregas a fazer</div>` : ""}</div></div>`).join("") : `<div class="vazio">Nenhum motorista registrou entrega com localização ${ehHoje ? "hoje ainda" : "neste dia"}.</div>`)
      + (sem.length ? `<div class="ap-h">Sem posição <span class="muted">têm entregas a fazer e nenhuma baixa no aplicativo ${ehHoje ? "hoje" : "no dia"}</span></div>` + sem.map((x) => `<div class="it ${m.mapaMot === x.nome ? "sel" : ""}" data-mm="${esc(x.nome)}"><div class="st warn">?</div><div class="bd"><div class="t">${esc(x.nome)}</div><div class="d">${x.pend.length} entrega(s) a fazer (aparecem no mapa pelo endereço do cliente)</div></div></div>`).join("") : "");
    box.querySelectorAll("[data-mm]").forEach((x) => x.onclick = () => { m.mapaMot = m.mapaMot === x.dataset.mm ? null : x.dataset.mm; m.mapaAjustar = true; mapaLista(m, t); mapaDesenhar(m); });
  }
  function telaMapa(t, m) {
    m.mapaDiaSel = m.mapaDiaSel || hoje();
    t.innerHTML = `<div class="chips"><span class="chip" id="mapaVoltar">‹ Indicadores</span>
        <span class="chip ${m.mapaDiaSel === hoje() ? "on" : ""}" data-md2="${hoje()}">Hoje</span><span class="chip ${m.mapaDiaSel === C.addDias(hoje(), -1) ? "on" : ""}" data-md2="${C.addDias(hoje(), -1)}">Ontem</span>
        <input type="date" id="mapaData" class="hsel" style="margin-left:0" value="${m.mapaDiaSel}" max="${hoje()}">
        <span class="chip ${m.mapaPend !== false ? "on" : ""}" id="mapaPendBt">○ A entregar</span><span class="chip" id="mapaTodos">Ver todos</span><span class="chip" id="mapaRec">↻ Atualizar</span></div>
      <p class="muted" id="mapaInfo" style="font-size:12.5px;margin:0 2px 8px">Buscando…</p>
      <div class="mapgrid"><div id="mapaBox" class="mapbox"><div class="vazio">Carregando o mapa…</div></div><div id="mapaLista" class="lst maplst"></div></div>
      <p class="muted" style="font-size:12px;margin:10px 2px">O caminhão marca o local da <b>última baixa</b> que o motorista registrou no aplicativo (chegada, entrega, adiamento ou devolução) — não é rastreamento ao vivo: entre uma entrega e outra ele fica parado no último cliente. Bolinha cheia = entrega feita, na ordem do dia; vermelha = adiada ou devolvida; bolinha vazada = entrega que ainda falta, no endereço do cliente. Motorista que não usa o aplicativo não tem posição. Atualiza sozinho a cada 2 minutos.</p>`;
    const sair = () => { if (m.mapaTimer) { clearInterval(m.mapaTimer); m.mapaTimer = null; } if (m.mapaObj) { try { m.mapaObj.mapa.remove(); } catch (_) {} m.mapaObj = null; } };
    sair();
    el("mapaVoltar").onclick = () => { sair(); m.mapa = false; render(); };
    t.querySelectorAll("[data-md2]").forEach((x) => x.onclick = () => { m.mapaDiaSel = x.dataset.md2; m.mapaLista = null; m.mapaMot = null; render(); });
    el("mapaData").onchange = (e) => { if (e.target.value) { m.mapaDiaSel = e.target.value; m.mapaLista = null; m.mapaMot = null; render(); } };
    el("mapaPendBt").onclick = () => { m.mapaPend = m.mapaPend === false; render(); };
    el("mapaTodos").onclick = () => { m.mapaMot = null; m.mapaAjustar = true; mapaLista(m, t); mapaDesenhar(m); };
    el("mapaRec").onclick = () => mapaAtualizar(m, t);
    mapaLista(m, t);
    if (!document.getElementById("leafletCss")) { const l = document.createElement("link"); l.id = "leafletCss"; l.rel = "stylesheet"; l.href = LEAFLET_CSS; document.head.appendChild(l); }
    carregarScript(LEAFLET_JS).then(() => {
      if (S.mon !== m || !m.mapa || S.rota !== "motoristas" || !document.getElementById("mapaBox")) return;
      const L = window.L, box = el("mapaBox"); box.innerHTML = "";
      const mapa = L.map(box, { zoomControl: true, attributionControl: true }).setView([-8.05, -34.9], 9);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap" }).addTo(mapa);
      m.mapaObj = { mapa, camada: L.layerGroup().addTo(mapa), ajustado: false };
      mapaDesenhar(m);
      mapaAtualizar(m, t);
      m.mapaTimer = setInterval(() => { if (S.mon !== m || !m.mapa || S.rota !== "motoristas" || !document.getElementById("mapaBox")) { sair(); return; } if (m.mapaDiaSel === hoje()) mapaAtualizar(m, t, true); }, 120000);
    }).catch(() => { const b = document.getElementById("mapaBox"); if (b) b.innerHTML = `<div class="msg err">Não consegui carregar o mapa. Verifique a internet e toque em Atualizar.</div>`; mapaAtualizar(m, t); });
  }

  const semAcento = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  function monFiltrarLista(t, busca) {
    const q = semAcento(busca).trim();
    t.querySelectorAll(".it[data-mot]").forEach((x) => { x.style.display = !q || semAcento(x.dataset.mot).includes(q) ? "" : "none"; });
  }
  function telaMotoristas(t) {
    if (!PERM("monitor_entregas")) { t.innerHTML = `<div class="vazio">Esta rotina não está liberada para o seu usuário. Peça ao administrador (Administração › Usuários › Rotinas liberadas).</div>`; return; }
    const m = S.mon = S.mon || { periodo: "mes", ordem: "entregas", mot: null, dia: null, fMot: [], fVeic: "", fDow: [], busca: "", filtros: false };
    if (m.mapa) { telaMapa(t, m); return; }
    const [ini, fim] = monFaixa(m.periodo), [pIni, pFim] = monAnterior(m.periodo, ini, fim);
    monCarregar();
    const nFiltros = (m.mot ? 0 : m.fMot.length) + (m.fVeic ? 1 : 0) + m.fDow.length;
    const chips = `<div class="chips">${MON_PER.map(([v, l]) => `<span class="chip ${m.periodo === v ? "on" : ""}" data-mp="${v}">${l}</span>`).join("")}<span class="chip mapbt" id="monMapaBt">🗺 Mapa do dia</span></div>
      <p class="muted" style="font-size:12.5px;margin:0 2px 10px">${ini === fim ? dm(ini) : `${dm(ini)} a ${dm(fim)}`} · fonte: Fusion (baixas feitas pelo motorista no aplicativo)</p>`;
    const ligar = () => {
      t.querySelectorAll("[data-mp]").forEach((x) => x.onclick = () => { m.periodo = x.dataset.mp; m.dia = null; render(); });
      t.querySelectorAll("[data-mo]").forEach((x) => x.onclick = () => { m.ordem = x.dataset.mo; render(); });
      t.querySelectorAll("[data-mot]").forEach((x) => x.onclick = () => { m.mot = x.dataset.mot || null; m.dia = null; render(); window.scrollTo(0, 0); });
      t.querySelectorAll("[data-md]").forEach((x) => x.onclick = () => monAbrirDia(m.mot, x.dataset.md));
      const alt = (lista, v) => { const i = lista.indexOf(v); if (i < 0) lista.push(v); else lista.splice(i, 1); };
      t.querySelectorAll("[data-fm]").forEach((x) => x.onclick = () => { alt(m.fMot, x.dataset.fm); render(); });
      t.querySelectorAll("[data-fd]").forEach((x) => x.onclick = () => { alt(m.fDow, +x.dataset.fd); m.dia = null; render(); });
      t.querySelectorAll("[data-prob]").forEach((x) => x.onclick = () => monAbrirProb(m.mot));
      t.querySelectorAll(".bd[data-cli]").forEach((x) => x.onclick = () => abrirLoja(+x.dataset.cli));
      const mb = el("monMapaBt"); if (mb) mb.onclick = () => { m.mapa = true; render(); window.scrollTo(0, 0); };
      const fb = el("monFbt"); if (fb) fb.onclick = () => { m.filtros = !m.filtros; render(); };
      const fl = el("monLimpa"); if (fl) fl.onclick = () => { m.fMot = []; m.fVeic = ""; m.fDow = []; m.dia = null; render(); };
      const fv = el("monVeic"); if (fv) fv.onchange = () => { m.fVeic = fv.value; m.dia = null; render(); };
      const bs = el("monBusca"); if (bs) bs.oninput = () => { m.busca = bs.value; monFiltrarLista(t, m.busca); };
      monFiltrarLista(t, m.busca);
    };
    const filtrosHtml = (todos) => {
      const nomes = [...new Set(todos.map((x) => x.motorista))].sort(), placas = [...new Set(todos.flatMap((x) => String(x.veiculos || "").split(",").map((v) => v.trim()).filter(Boolean)))].sort();
      return `<div class="monf">${m.mot ? "" : `<input type="search" id="monBusca" placeholder="Buscar motorista…" value="${esc(m.busca || "")}">`}
          <span class="chip ${m.filtros || nFiltros ? "on" : ""}" id="monFbt">⚙ Filtros${nFiltros ? " · " + nFiltros : ""}</span>${nFiltros ? `<span class="chip" id="monLimpa">✕ Limpar</span>` : ""}</div>
        ${m.filtros ? `<div class="card monfp">
          ${m.mot ? "" : `<div class="l">Motoristas <span class="muted">toque para escolher um ou vários</span></div><div class="chips wrap">${nomes.map((n) => `<span class="chip ${m.fMot.includes(n) ? "on" : ""}" data-fm="${esc(n)}">${esc(n)}</span>`).join("")}</div>`}
          <div class="l">Dia da semana</div><div class="chips wrap">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<span class="chip ${m.fDow.includes(d) ? "on" : ""}" data-fd="${d}">${DIAS_C[d]}</span>`).join("")}</div>
          <div class="l">Veículo</div><select id="monVeic"><option value="">Todos os veículos</option>${placas.map((p) => `<option ${m.fVeic === p ? "selected" : ""}>${esc(p)}</option>`).join("")}</select>
        </div>` : ""}`;
    };
    if (m.erro) { t.innerHTML = `${chips}<div class="msg err">${esc(m.erro)}</div>`; ligar(); return; }
    if (!m.dados) { t.innerHTML = `${chips}<div class="vazio">Calculando o desempenho das entregas…</div>`; ligar(); return; }
    const base = m.dados.filter(monPassa(m, !!m.mot)), baseAnt = m.ant ? m.ant.filter(monPassa(m, !!m.mot)) : null;
    const porMot = new Map(); base.forEach((x) => { if (!porMot.has(x.motorista)) porMot.set(x.motorista, []); porMot.get(x.motorista).push(x); });
    const antDe = (nome) => baseAnt ? monResumo(baseAnt.filter((x) => x.motorista === nome)) : null;
    const passaEv = (x) => (m.mot ? x.motorista === m.mot : !m.fMot.length || m.fMot.includes(x.motorista)) && (!m.fDow.length || m.fDow.includes(monDow(x.dia)));
    const evBase = m.ev && !m.fVeic ? m.ev.filter(passaEv) : null, evAntBase = m.evAnt && !m.fVeic ? m.evAnt.filter(passaEv) : null;
    const evPorMot = new Map(); (evBase || []).forEach((x) => { if (!evPorMot.has(x.motorista)) evPorMot.set(x.motorista, []); evPorMot.get(x.motorista).push(x); });
    const compTxt = (A) => A && (A.entregas || A.saidas) ? `<p class="muted" style="font-size:12px;margin:8px 2px 0">▲▼ comparado com ${pIni === pFim ? dm(pIni) : `${dm(pIni)} a ${dm(pFim)}`}</p>` : "";

    // ---------------- um motorista
    if (m.mot) {
      const rows = (porMot.get(m.mot) || []).slice().sort((a, b) => b.dia.localeCompare(a.dia)), r = monResumo(rows), A0 = antDe(m.mot), A = A0 && A0.entregas ? A0 : {};
      const meses = new Map(); rows.forEach((x) => { const k = x.dia.slice(0, 7); if (!meses.has(k)) meses.set(k, []); meses.get(k).push(x); });
      t.innerHTML = `${chips}${filtrosHtml(m.dados.filter((x) => x.motorista === m.mot))}
        <div class="acts" style="margin:0 0 10px"><span class="chip" data-mot="">‹ Todos os motoristas</span></div>
        <div class="ap-h" style="margin-top:0">${esc(m.mot)} <span class="muted">${r.veic.size ? esc([...r.veic].slice(0, 4).join(", ")) + (r.veic.size > 4 ? "…" : "") : ""}</span></div>
        ${monAvisoLote(r) ? `<div class="msg info">⚠ ${pct(r.pLote)} dos clientes foram baixados menos de 2 minutos depois do anterior. Quando o motorista dá várias baixas de uma vez, os horários e o ritmo abaixo ficam pouco confiáveis.</div>` : ""}
        ${!r.entregas && r.saidas >= 10 ? `<div class="msg info">⚠ ${r.saidas} entregas saíram com este motorista no período e nenhuma teve baixa no aplicativo.</div>` : ""}
        <div class="tiles">
          <div class="tile"><div class="l">🚚 Entregas feitas</div><div class="v">${fmtInt.format(r.entregas)}${monDelta(r.entregas, A.entregas)}</div><div class="s">${r.dias} dia(s) com entrega · ${dec1(r.media)} por dia${monDelta(r.media, A.media)}</div></div>
          <div class="tile"><div class="l">📍 Clientes atendidos</div><div class="v">${fmtInt.format(r.paradas)}${monDelta(r.paradas, A.paradas)}</div><div class="s">${dec1(r.mediaParadas)} por dia</div></div>
          <div class="tile"><div class="l">⏱ Ritmo</div><div class="v">${r.ritmo ? dec1(r.ritmo) : "—"}<small>${r.ritmo ? " clientes/hora" : ""}</small>${monDelta(r.ritmo, A.ritmo)}</div><div class="s">${r.minParada ? `1 cliente a cada ${Math.round(r.minParada)} min · ` : ""}${r.dias ? `das ${mh(r.ini)} às ${mh(r.fim)} (média)` : ""}</div></div>
          <div class="tile"><div class="l">⚡ Entregue no dia da saída</div><div class="v">${r.pMesmo == null ? "—" : pct(r.pMesmo)}${monDelta(r.pMesmo, A.pMesmo, "pp")}</div><div class="s">${r.prazo == null ? "" : `em média ${dec1(r.prazo)} dia(s) depois da saída`}</div></div>
          <div class="tile"><div class="l">📄 Com canhoto</div><div class="v"><span class="${monCor(r.pCanhoto, 0.95, 0.85)}">${r.pCanhoto == null ? "—" : pct(r.pCanhoto)}</span>${monDelta(r.pCanhoto, A.pCanhoto, "pp")}</div><div class="s">${r.canhotos} de ${r.entregas}</div></div>
          <div class="tile"><div class="l">⚠️ Sem baixa</div><div class="v"><span class="${r.semBaixa ? "tx-bad" : "tx-ok"}">${r.semBaixa}</span></div><div class="s">saíram há 3 dias ou mais${r.problema ? ` · ${r.problema} com ocorrência/devolução` : ""}</div></div>
        </div>${compTxt(A0)}
        ${monBlocoEv(evBase && monResumoEv(evBase), evAntBase && monResumoEv(evAntBase), r, m)}
        ${meses.size > 1 ? `<div class="ap-h">Por mês</div><div class="lst">${[...meses.entries()].map(([k, l]) => { const x = monResumo(l); return `<div class="it"><div class="st info">${MESES_C[+k.slice(5) - 1]}</div><div class="bd"><div class="t">${fmtInt.format(x.entregas)} entregas · ${fmtInt.format(x.paradas)} clientes</div><div class="d">${x.dias} dia(s) · ${dec1(x.media)} entregas/dia · ${monRitmoTxt(x)} · ${x.pMesmo == null ? "—" : pct(x.pMesmo)} no dia da saída · ${x.pCanhoto == null ? "—" : pct(x.pCanhoto)} com canhoto</div></div></div>`; }).join("")}</div>` : ""}
        ${monBarras(rows, ini, fim)}
        ${monSemana(m.dados.filter((x) => x.motorista === m.mot && (!m.fVeic || monPassa(Object.assign({}, m, { fDow: [] }), true)(x))), m.ev && !m.fVeic ? m.ev.filter((x) => x.motorista === m.mot) : null, m)}
        <div class="ap-h">Dia a dia <span class="muted">toque para ver as entregas</span></div>
        <div class="lst">${rows.filter((x) => x.entregas || x.saidas).map((x) => { const a = tmin(x.primeira), b = tmin(x.ultima), rit = x.paradas >= 3 && b - a >= 60 ? (x.paradas - 1) / ((b - a) / 60) : null; return `<div class="it" data-md="${x.dia}"><div class="st ${x.entregas ? "ok" : "warn"}">${x.dia.slice(8)}</div><div class="bd">
            <div class="t">${dm(x.dia)} (${diaSem(x.dia)}) · ${x.entregas} entrega(s)${x.paradas ? ` em ${x.paradas} cliente(s)` : ""}</div>
            <div class="d">${[x.entregas ? `${mh(a)} às ${mh(b)}` : "", rit ? `${dec1(rit)} clientes/hora` : "", x.entregas ? `${x.canhotos} com canhoto` : "", x.lote && x.paradas && x.lote / x.paradas >= 0.4 ? `${x.lote} baixas em sequência` : "", x.saidas ? `saíram ${x.saidas}${x.saidas_abertas ? `, ${x.saidas_abertas} sem baixa` : ""}` : ""].filter(Boolean).join(" · ")}</div></div><div class="rt">${m.dia === x.dia ? "▾" : "›"}</div></div>${m.dia === x.dia ? monDiaHtml(m) : ""}`; }).join("") || `<div class="vazio">Nenhuma entrega deste motorista no período.</div>`}</div>`;
      ligar(); return;
    }

    // ---------------- todos os motoristas
    const linhas = [...porMot.entries()].map(([nome, rows]) => ({ nome, r: monResumo(rows) })).filter((l) => l.r.entregas || l.r.saidas);
    const evCache = new Map(), evDe = (nome) => { if (!evCache.has(nome)) evCache.set(nome, monResumoEv(evPorMot.get(nome) || [])); return evCache.get(nome); };
    const ord = { entregas: (l) => l.r.entregas, media: (l) => l.r.media, ritmo: (l) => l.r.ritmo || 0, prazo: (l) => l.r.pMesmo == null ? -1 : l.r.pMesmo, sembaixa: (l) => l.r.semBaixa,
      valor: (l) => evDe(l.nome).valor || 0, atend: (l) => evDe(l.nome).atend || 0, insucesso: (l) => evDe(l.nome).insucesso || 0 }[m.ordem];
    linhas.sort((a, b) => ord(b) - ord(a) || b.r.entregas - a.r.entregas);
    const T = monResumo(base), ativos = linhas.filter((l) => l.r.entregas).length, TA0 = baseAnt ? monResumo(baseAnt) : null, TA = TA0 && TA0.entregas ? TA0 : {};
    const semApp = linhas.filter((l) => !l.r.entregas && l.r.saidas >= 10);
    t.innerHTML = `${chips}${filtrosHtml(m.dados)}
      <div class="tiles">
        <div class="tile"><div class="l">🚚 Entregas feitas</div><div class="v">${fmtInt.format(T.entregas)}${monDelta(T.entregas, TA.entregas)}</div><div class="s">${T.diasCalendario ? `${dec1(T.entregas / T.diasCalendario)} por dia · ` : ""}${ativos} motorista(s)</div></div>
        <div class="tile"><div class="l">📍 Clientes atendidos</div><div class="v">${fmtInt.format(T.paradas)}${monDelta(T.paradas, TA.paradas)}</div><div class="s">${dec1(T.mediaParadas)} por motorista por dia</div></div>
        <div class="tile"><div class="l">⏱ Ritmo da equipe</div><div class="v">${T.ritmo ? dec1(T.ritmo) : "—"}<small>${T.ritmo ? " clientes/hora" : ""}</small>${monDelta(T.ritmo, TA.ritmo)}</div><div class="s">${T.dias ? `primeira entrega ${mh(T.ini)} · última ${mh(T.fim)} (média)` : ""}</div></div>
        <div class="tile"><div class="l">⚡ Entregue no dia da saída</div><div class="v">${T.pMesmo == null ? "—" : pct(T.pMesmo)}${monDelta(T.pMesmo, TA.pMesmo, "pp")}</div><div class="s">${T.prazo == null ? "" : `em média ${dec1(T.prazo)} dia(s) depois da saída`}</div></div>
        <div class="tile"><div class="l">📄 Com canhoto</div><div class="v"><span class="${monCor(T.pCanhoto, 0.95, 0.85)}">${T.pCanhoto == null ? "—" : pct(T.pCanhoto)}</span>${monDelta(T.pCanhoto, TA.pCanhoto, "pp")}</div><div class="s">${fmtInt.format(T.canhotos)} de ${fmtInt.format(T.entregas)} entregas</div></div>
        <div class="tile" data-mo="sembaixa"><div class="l">⚠️ Sem baixa</div><div class="v"><span class="${T.semBaixa ? "tx-bad" : "tx-ok"}">${fmtInt.format(T.semBaixa)}</span></div><div class="s">saíram há 3 dias ou mais e não têm registro de entrega</div></div>
      </div>${compTxt(TA0)}
      ${monBlocoEv(evBase && monResumoEv(evBase), evAntBase && monResumoEv(evAntBase), T, m)}${m.fVeic && m.ev ? `<p class="muted" style="font-size:12px;margin:8px 2px 0">Os indicadores do aplicativo não são filtrados por veículo; limpe o filtro de veículo para vê-los.</p>` : ""}
      ${semApp.length ? `<div class="msg info" style="margin-top:10px">⚠ Sem nenhuma baixa no aplicativo no período: ${semApp.map((l) => `${esc(l.nome)} (${l.r.saidas} entregas)`).join(", ")}.</div>` : ""}
      ${monAvisoLote(T) ? `<div class="msg info" style="margin-top:10px">⚠ ${pct(T.pLote)} dos clientes foram baixados menos de 2 minutos depois do anterior (várias baixas de uma vez). Onde isso acontece, horário e ritmo ficam pouco confiáveis — veja por motorista.</div>` : ""}
      ${monBarras(base, ini, fim)}
      ${monSemana(m.dados.filter(monPassa(Object.assign({}, m, { fDow: [] }), false)), m.ev && !m.fVeic ? m.ev.filter((x) => !m.fMot.length || m.fMot.includes(x.motorista)) : null, m)}
      <div class="ap-h">Motoristas <button class="chip" id="monCsv">⬇ Baixar planilha</button></div>
      <div class="chips">${MON_ORD.map(([v, l]) => `<span class="chip ${m.ordem === v ? "on" : ""}" data-mo="${v}">${l}</span>`).join("")}</div>
      <div class="lst">${linhas.map(({ nome, r }, i) => `<div class="it" data-mot="${esc(nome)}"><div class="st ${!r.entregas ? "bad" : i < 3 && m.ordem !== "sembaixa" ? "ok" : ""}">${i + 1}</div><div class="bd">
          <div class="t">${esc(nome)}</div>
          <div class="d"><b>${fmtInt.format(r.entregas)}</b> entregas em ${r.dias} dia(s) · <b class="${r.entregas && T.media ? monCor(r.media / T.media, 1, 0.7) : ""}">${dec1(r.media)}</b> por dia${(() => { const a = antDe(nome); return a && a.entregas ? monDelta(r.media, a.media) : ""; })()} · ${dec1(r.mediaParadas)} clientes por dia</div>
          <div class="d">${r.entregas ? `${monRitmoTxt(r)} · das ${mh(r.ini)} às ${mh(r.fim)} · ${pct(r.pMesmo)} no dia da saída · <span class="${monCor(r.pCanhoto, 0.95, 0.85)}">${pct(r.pCanhoto)} com canhoto</span>` : `<span style="color:var(--bad)">nenhuma baixa no aplicativo</span> · ${r.saidas} entregas saíram`}</div>
          ${(() => { const e = evPorMot.has(nome) ? monResumoEv(evPorMot.get(nome)) : null; return e && e.tem ? `<div class="d">📱 ${[e.atend != null ? minTxt(e.atend) + " no cliente" : "", e.desloc != null ? minTxt(e.desloc) + " entre clientes" : "", e.valor ? brl(e.valor) : "", e.km ? fmtInt.format(Math.round(e.km)) + " km" : "", e.insucesso ? `<span class="tx-bad">${e.insucesso} adiada(s)/devolvida(s)</span>` : "", e.pLocal != null ? `<span class="${monCor(e.pLocal, 0.9, 0.75)}">${pct(e.pLocal)} no local</span>` : ""].filter(Boolean).join(" · ")}</div>` : ""; })()}
          ${r.semBaixa || monAvisoLote(r) ? `<div class="d" style="color:var(--bad)">${[r.semBaixa ? `${r.semBaixa} sem baixa há 3+ dias` : "", monAvisoLote(r) ? `${pct(r.pLote)} das baixas em sequência` : ""].filter(Boolean).join(" · ")}</div>` : ""}
        </div><div class="rt">›</div></div>`).join("") || `<div class="vazio">Nenhuma entrega no período.</div>`}</div>
      <p class="muted" style="font-size:12px;margin:10px 2px">Como ler: <b>entregas</b> conta cada pedido baixado; <b>clientes</b> conta cada parada. O <b>ritmo</b> é quantos clientes por hora entre a primeira e a última baixa do dia (dias com 3 clientes ou mais). <b>No dia da saída</b> compara a data da baixa com a data em que a carga saiu. <b>Sem baixa</b> são entregas que saíram há 3 dias ou mais e continuam sem registro. <b>Cores</b>: canhoto verde a partir de 95% e amarelo a partir de 85%; entregas por dia verde quando igual ou acima da média da equipe e vermelho abaixo de 70% dela.</p>`;
    ligar();
    const bt = el("monCsv"); if (bt) bt.onclick = (e) => { e.stopPropagation(); monCsv(linhas, ini, fim, evDe); };
  }

  // ------------------------------------------------------------------ CANHOTOS DE ENTREGA (financeiro / cobrança)
  // A pessoa digita o número da NF; o pedido vai para a tabela canhoto_consultas e o agente do Winthor/Fusion
  // responde em alguns segundos com a entrega e a foto do canhoto, em qualquer data.
  // Só aparece para quem tem a rotina "canhotos" marcada (o banco confere de novo na consulta).
  const CAN_ST = { entregue: ["ok", "✔", "Entregue"], em_rota: ["info", "🚚", "Em rota"], pendente: ["", "•", "Aguardando saída"], cancelada: ["bad", "✕", "Carga cancelada"] };
  const canDh = (s) => s ? `${String(s).slice(8, 10)}/${String(s).slice(5, 7)}/${String(s).slice(0, 4)}${String(s).length > 10 ? " " + String(s).slice(11, 16) : ""}` : "";
  const canD = (s) => s ? `${String(s).slice(8, 10)}/${String(s).slice(5, 7)}/${String(s).slice(0, 4)}` : "";
  const canErro = (m) => /does not exist|schema cache|relation/i.test(m) ? "A consulta de canhotos ainda não foi criada no banco (schema_canhotos.sql)."
    : /row-level security|permission denied|violates/i.test(m) ? "Seu usuário não tem a rotina de canhotos liberada." : m;
  async function canRecentes() {
    const { data } = await sb.from("canhoto_consultas").select("id,numnota,status,mensagem,criado_em").eq("pedido_por", P.id).order("id", { ascending: false }).limit(12);
    if (data && S.can) { S.can.recentes = data; if (S.rota === "canhotos" && !S.can.itens.some((x) => !x.pronto)) render(); }
  }
  // "396508, 396509 396510" -> ["396508", "396509", "396510"] (vírgula, espaço, ponto e vírgula ou linha separam)
  const CAN_MAX = 30;
  function canLerNumeros(texto) {
    const nums = [...new Set(String(texto || "").split(/[^0-9]+/).map((x) => x.replace(/^0+/, "")).filter(Boolean))];
    if (!nums.length) return { erro: "Digite o número da nota fiscal (só números). Para várias, separe por vírgula." };
    const grande = nums.find((x) => x.length > 9);
    if (grande) return { erro: `"${grande}" tem dígitos demais para uma nota fiscal. Faltou uma vírgula entre dois números?` };
    if (nums.length > CAN_MAX) return { erro: `São ${nums.length} notas; consulte no máximo ${CAN_MAX} por vez.` };
    return { nums };
  }
  // Pede ao agente as notas de "itens" (objetos de S.can.itens) e acompanha até todas responderem
  async function canPedir(itens, forcar, vez) {
    const c = S.can, vivo = () => S.can === c && c.vez === vez, pintar = () => { if (vivo() && S.rota === "canhotos") render(); };
    const fechar = (it, campos) => Object.assign(it, { pronto: true, demora: false }, campos);
    itens.forEach((it) => Object.assign(it, { pronto: false, consulta: null, erro: null, guardada: false, demora: false, id: null }));
    pintar();
    try {
      let falta = itens;
      if (!forcar) {
        // consultadas há pouco (por qualquer pessoa da cobrança) e já com foto: abrem na hora
        const { data: ja, error: e0 } = await sb.from("canhoto_consultas").select("*").in("numnota", itens.map((it) => Number(it.nf))).eq("status", "ok")
          .gte("criado_em", new Date(Date.now() - 12 * 3600e3).toISOString()).order("id", { ascending: false }).limit(200);
        if (e0) throw new Error(e0.message);
        for (const it of itens) {
          const r = (ja || []).find((x) => String(x.numnota) === it.nf && (x.resultado?.entregas || []).some((e) => (e.fotos || []).length));
          if (r) fechar(it, { consulta: r, guardada: true });
        }
        falta = itens.filter((it) => !it.pronto);
        if (!vivo()) return;
        if (falta.length < itens.length) pintar();
      }
      if (falta.length) {
        const { data: novos, error } = await sb.from("canhoto_consultas").insert(falta.map((it) => ({ numnota: Number(it.nf) }))).select("id,numnota");
        if (error) throw new Error(error.message);
        falta.forEach((it) => { it.id = ((novos || []).find((n) => String(n.numnota) === it.nf && !falta.some((o) => o !== it && o.id === n.id)) || {}).id || null; if (!it.id) fechar(it, { erro: "Não consegui registrar a consulta desta nota." }); });
        const t0 = Date.now(), limite = 150000 + 20000 * falta.length;
        while (falta.some((it) => !it.pronto)) {
          await new Promise((r) => setTimeout(r, 2000));
          if (!vivo()) return;
          const abertos = falta.filter((it) => !it.pronto);
          const { data: rs } = await sb.from("canhoto_consultas").select("*").in("id", abertos.map((it) => it.id));
          let mudou = false;
          for (const it of abertos) {
            const r = (rs || []).find((x) => x.id === it.id);
            if (r && r.status !== "pendente") { fechar(it, { consulta: r }); mudou = true; }
            else if (Date.now() - t0 > limite) { fechar(it, { erro: "O agente do Winthor não respondeu. Ele pode estar parado — avise o administrador e tente de novo em alguns minutos." }); mudou = true; }
            else if (Date.now() - t0 > 25000 + 8000 * falta.length && !it.demora) { it.demora = true; mudou = true; }
          }
          if (mudou) pintar();
        }
      }
    } catch (e) { itens.filter((it) => !it.pronto).forEach((it) => fechar(it, { erro: canErro(e.message) })); }
    if (vivo()) { pintar(); canRecentes(); }
  }
  function canBuscar(texto, forcar) {
    const c = S.can, lido = canLerNumeros(texto);
    c.vez++; c.erro = lido.erro || null; c.itens = (lido.nums || []).map((nf) => ({ nf, pronto: false }));
    if (lido.nums) c.nf = lido.nums.join(", ");
    if (lido.erro) return render();
    return canPedir(c.itens, forcar, c.vez);
  }
  // ---- PDF da nota fiscal (DANFE): clique no ícone 🧾 da nota. O agente traz o XML autorizado do Winthor
  // (tabela nf_xml_pedidos) e o PDF é desenhado aqui no navegador (danfe.js + jsPDF, carregados só quando alguém pede).
  const LIBS_DANFE = [LIBS_PDF[0], "danfe.js"];
  const canPdfChave = (n) => n.numtransvenda ? "t" + n.numtransvenda : `n${n.numnota}_${n.filial || ""}`;
  const canPdfErro = (m) => /does not exist|schema cache|relation/i.test(m) ? "a impressão da nota ainda não foi criada no banco (schema_nf_pdf.sql)."
    : /row-level security|permission denied|violates/i.test(m) ? "seu usuário não tem a rotina de canhotos liberada." : m;
  async function canNfXml(n) {
    // pedido respondido há pouco por mim: reaproveita sem ir ao Winthor de novo
    let q = sb.from("nf_xml_pedidos").select("id,xml,info").eq("pedido_por", P.id).eq("numnota", n.numnota).eq("status", "ok").not("xml", "is", null);
    q = n.numtransvenda ? q.eq("numtransvenda", n.numtransvenda) : n.filial ? q.eq("codfilial", String(n.filial)) : q;
    const { data: ja, error: e0 } = await q.order("id", { ascending: false }).limit(1);
    if (e0) throw new Error(e0.message);
    if (ja && ja[0]) return ja[0];
    const { data: novo, error } = await sb.from("nf_xml_pedidos").insert({ numnota: n.numnota, numtransvenda: n.numtransvenda || null, codfilial: n.filial ? String(n.filial) : null }).select("id").single();
    if (error) throw new Error(error.message);
    const t0 = Date.now();
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000));
      const { data: r } = await sb.from("nf_xml_pedidos").select("status,mensagem").eq("id", novo.id).maybeSingle();   // o XML só é baixado quando estiver pronto
      if (r && r.status === "ok") { const { data: x, error: e2 } = await sb.from("nf_xml_pedidos").select("id,xml,info").eq("id", novo.id).single(); if (e2) throw new Error(e2.message); return x; }
      if (r && r.status !== "pendente") throw new Error(r.mensagem || "o Winthor não devolveu a nota.");
      if (Date.now() - t0 > 100000) throw new Error("o agente do Winthor não respondeu. Ele pode estar parado — avise o administrador e tente de novo em alguns minutos.");
    }
  }
  async function canNfPdf(chave, baixar) {
    const c = S.can, n = c && c.notas[chave];
    if (!n || (c.pdf[chave] && c.pdf[chave].estado === "buscando")) return;
    const pintar = () => { if (S.can === c && S.rota === "canhotos") render(); };
    // a aba é aberta já no clique (depois da espera o navegador bloquearia); o PDF entra nela quando ficar pronto
    let aba = null;
    if (!baixar) { try { aba = window.open("", "_blank"); if (aba) aba.document.write(`<title>NF ${n.numnota}</title><p style="font:16px system-ui;padding:24px">Montando o PDF da NF ${n.numnota}…</p>`); } catch (_) { aba = null; } }
    const ant = c.pdf[chave];
    c.pdf[chave] = { estado: "buscando", blob: ant && ant.blob, nome: ant && ant.nome }; pintar();
    try {
      let { blob, nome } = c.pdf[chave];
      if (!blob) {
        const [r] = await Promise.all([canNfXml(n), ...LIBS_DANFE.map(carregarScript)]);
        const JsPDF = window.jspdf && window.jspdf.jsPDF;
        if (!JsPDF || !window.MixDanfe) throw new Error("o gerador de PDF não carregou. Tente de novo.");
        const nf = MixDanfe.ler(r.xml);
        const doc = MixDanfe.montar(JsPDF, nf, { cancelada: !!(n.cancelada || (r.info && r.info.cancelada)), protocolo: r.info && r.info.protocolo });
        blob = doc.output("blob"); nome = MixDanfe.nomeArquivo(nf);
      }
      c.pdf[chave] = { estado: "pronto", blob, nome };
      if (aba && !aba.closed) { const url = URL.createObjectURL(blob); aba.location.replace(url); setTimeout(() => URL.revokeObjectURL(url), 10 * 60000); }
      else { baixarArquivo(blob, nome); toast("PDF da NF baixado: " + nome); }
    } catch (e) {
      if (aba && !aba.closed) aba.close();
      c.pdf[chave] = { estado: "erro", msg: canPdfErro(String(e.message || e)) };
    }
    pintar();
  }
  function telaCanhotos(t) {
    if (!PERM("canhotos")) { t.innerHTML = `<div class="vazio">Esta rotina não está liberada para o seu usuário. Peça ao administrador (Administração › Usuários › Rotinas liberadas).</div>`; return; }
    if (!S.can) { S.can = { nf: "", itens: [], erro: null, recentes: [], vez: 0, pdf: {}, notas: {} }; canRecentes(); }
    const c = S.can, varias = c.itens.length > 1, buscando = c.itens.some((x) => !x.pronto);
    const nota = (n) => { const pk = canPdfChave(n), pe = c.pdf[pk]; return `<div class="it"><div class="st ${n.cancelada ? "bad" : ""}" data-nfpdf="${esc(pk)}" role="button" tabindex="0" title="Abrir o DANFE (PDF da nota fiscal) para imprimir" style="cursor:pointer;box-shadow:0 0 0 1.5px var(--brand)">${pe && pe.estado === "buscando" ? `<span class="spinner dark"></span>` : "🧾"}</div><div class="bd">
        <div class="t">NF ${n.numnota}${n.valor != null ? " · " + fmtBRL.format(n.valor) : ""}${n.cancelada ? ` <span class="badge bad">cancelada no Winthor</span>` : ""}</div>
        <div class="d">${esc(n.cliente || "Cliente " + (n.codcli ?? ""))}${n.codcli ? " (" + n.codcli + ")" : ""}${n.fantasia && n.fantasia !== n.cliente ? " · " + esc(n.fantasia) : ""}</div>
        <div class="d">${[n.emissao ? "saída " + canD(n.emissao) : "", n.numped ? "pedido " + n.numped : "", n.carga ? "carga " + esc(n.carga) : "", n.filial ? "filial " + esc(n.filial) : "", n.vendedor ? esc(n.vendedor) : ""].filter(Boolean).join(" · ")}</div>
        ${pe && pe.estado === "buscando" ? `<div class="d">Buscando a nota fiscal no Winthor para montar o PDF…</div>` : pe && pe.estado === "erro" ? `<div class="d" style="color:var(--bad)">PDF da NF: ${esc(pe.msg)}</div>`
          : pe && pe.estado === "pronto" ? `<div class="acts"><span class="chip" data-nfpdf="${esc(pk)}">🖨 Abrir DANFE de novo</span><span class="chip" data-nfpdf="${esc(pk)}" data-baixar="1">⬇ Baixar PDF</span></div>` : ""}
      </div></div>`; };
    const entrega = (e, nf) => { const s = CAN_ST[e.status] || CAN_ST.pendente; return `<div class="it"><div class="st ${s[0]}">${s[1]}</div><div class="bd">
        <div class="t">${s[2]}${e.entregue_em ? " em " + canDh(e.entregue_em) : ""}</div>
        <div class="d">${[e.carga ? "carga " + esc(e.carga) : "", e.pedido ? "pedido " + esc(e.pedido) : "", e.saida_em ? "saiu " + canDh(e.saida_em) : "", e.cidade ? esc(e.cidade) : ""].filter(Boolean).join(" · ")}</div>
        <div class="d">${[e.motorista ? "motorista " + esc(e.motorista) : "", e.veiculo ? esc(e.veiculo) : "", e.canhoto_em ? "canhoto enviado " + canDh(e.canhoto_em) : ""].filter(Boolean).join(" · ")}</div>
        ${e.ocorrencia ? `<div class="d" style="color:var(--bad)">⚠ ${esc(e.ocorrencia)}</div>` : ""}
        ${(e.fotos || []).length ? e.fotos.map((f, i) => `<div style="margin-top:10px">
            <a href="${esc(f.url)}" target="_blank" rel="noopener"><img src="${esc(f.url)}" alt="Canhoto da NF ${esc(nf)}" loading="lazy" style="display:block;max-width:100%;max-height:${varias ? 46 : 70}vh;border-radius:10px;border:1px solid var(--line)"></a>
            <div class="acts"><a class="chip" href="${esc(f.url)}" target="_blank" rel="noopener">📄 Abrir canhoto${e.fotos.length > 1 ? " " + (i + 1) : ""}</a><span class="chip" data-copiar="${esc(f.url)}">🔗 Copiar link</span>${f.em ? `<span class="muted" style="font-size:12.5px;align-self:center">foto de ${canDh(f.em)}</span>` : ""}</div></div>`).join("")
          : `<div class="msg info" style="margin:8px 0 0">${e.canhoto_em ? "O motorista enviou o canhoto, mas a foto não foi localizada no Fusion." : e.status === "entregue" ? "Entrega sem foto de canhoto no Fusion." : "Ainda não há canhoto: a entrega não foi concluída."}${e.erro_foto ? " " + esc(e.erro_foto) : ""}</div>`}
        ${(e.eventos || []).length ? `<details style="margin-top:8px"><summary class="muted" style="font-size:12.5px;cursor:pointer">Histórico da entrega (${e.eventos.length})</summary>
          ${e.eventos.map((v) => `<div class="d">${canDh(v.em)} · ${esc(v.descricao)}${v.obs ? " — " + esc(v.obs) : ""}</div>`).join("")}</details>` : ""}
      </div></div>`; };
    const comFoto = (it) => !!(it.consulta && (it.consulta.resultado?.entregas || []).some((e) => (e.fotos || []).length));
    const selo = (it) => !it.pronto ? `<span class="badge gray">procurando…</span>` : it.erro || it.consulta?.status === "erro" ? `<span class="badge bad">erro</span>`
      : comFoto(it) ? `<span class="badge ok">com canhoto</span>` : it.consulta?.status === "nao_encontrada" ? `<span class="badge warn">sem entrega</span>` : `<span class="badge warn">sem foto</span>`;
    const bloco = (it) => { const r = it.consulta, res = r && r.resultado; return `<section data-nf="${esc(it.nf)}">
      ${varias ? `<div class="ap-h" style="margin-top:22px;font-size:14px;color:var(--ink)"><b>NF ${esc(it.nf)}</b> ${selo(it)}</div>` : ""}
      ${!it.pronto ? `<div class="vazio"><span class="spinner dark"></span><div style="margin-top:8px">Procurando a NF ${esc(it.nf)} no Winthor e no Fusion…</div>${it.demora ? `<div style="margin-top:6px;font-size:12.5px">Está demorando mais que o normal. Aguarde mais um pouco.</div>` : ""}</div>`
      : it.erro ? `<div class="msg err">${esc(it.erro)}</div>`
      : `${r.status === "erro" ? `<div class="msg err">Não foi possível consultar: ${esc(r.mensagem || "erro")}</div>` : ""}
         ${r.status === "nao_encontrada" ? `<div class="msg info">${esc(r.mensagem || "Nota não encontrada.")}</div>` : ""}
         ${res && (res.notas || []).length ? `<div class="ap-h">Nota fiscal no Winthor</div><div class="lst">${res.notas.map(nota).join("")}</div>` : ""}
         ${res && (res.entregas || []).length ? `<div class="ap-h">Entrega${res.entregas.length > 1 ? "s" : ""} no Fusion <span class="muted">${res.entregas.length}${res.achado_por === "pedido" ? " · localizada pelo pedido" : ""}</span></div><div class="lst">${res.entregas.map((e) => entrega(e, it.nf)).join("")}</div>` : ""}
         ${res && (res.avisos || []).length ? `<p class="muted" style="font-size:12.5px;margin:8px 2px">Consulta parcial: ${res.avisos.map(esc).join(" · ")}</p>` : ""}
         <p class="muted" style="font-size:12.5px;margin:10px 2px">Consultado em ${new Date(r.criado_em).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}${it.guardada ? " (resultado guardado)" : ""}. <a href="#" data-denovo="${esc(it.nf)}">Consultar de novo</a></p>`}
    </section>`; };
    const prontos = c.itens.filter((x) => x.pronto).length;
    const corpo = c.erro ? `<div class="msg err">${esc(c.erro)}</div>`
      : !c.itens.length ? `<div class="vazio">Digite o número da nota fiscal para ver o canhoto assinado da entrega.<br>Para várias notas de uma vez, separe os números por vírgula.</div>`
      : `${varias ? `<div class="msg ${buscando ? "info" : "ok"}" id="canResumo" style="margin:10px 0 0">${buscando ? `Procurando ${c.itens.length} notas — ${prontos} de ${c.itens.length} respondidas.` : `${c.itens.length} notas consultadas: ${c.itens.filter(comFoto).length} com canhoto, ${c.itens.filter((x) => !comFoto(x)).length} sem.`}
           <div class="chips" style="padding:8px 0 0">${c.itens.map((it) => `<span class="chip" data-ir="${esc(it.nf)}">${!it.pronto ? "…" : comFoto(it) ? "📄" : "✕"} ${esc(it.nf)}</span>`).join("")}</div></div>` : ""}
         ${c.itens.map(bloco).join("")}`;
    t.innerHTML = `
      <form id="canForm" class="card card-pad" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin-bottom:6px">
        <div style="flex:1;min-width:180px"><label for="canNf" style="display:block;font-size:13px;color:var(--muted);margin-bottom:4px">Número da nota fiscal <span style="font-weight:400">(várias: separe por vírgula ou cole uma por linha)</span></label>
          <textarea id="canNf" rows="${String(c.nf).length > 60 || /\n/.test(c.nf) ? 3 : 1}" autocomplete="off" maxlength="600" placeholder="ex.: 396508, 396509" style="width:100%;font:inherit;padding:9px 12px;border:1px solid var(--line);border-radius:9px;resize:vertical;min-height:40px;display:block;box-sizing:border-box">${esc(c.nf)}</textarea></div>
        <button class="btn" id="canBt" ${buscando ? "disabled" : ""}>Buscar canhoto${varias ? "s" : ""}</button>
      </form>
      ${corpo}
      ${c.recentes.length ? `<div class="ap-h">Minhas últimas consultas</div><div class="chips">${c.recentes.map((x) => `<span class="chip ${c.itens.some((it) => it.consulta && it.consulta.id === x.id) ? "on" : ""}" data-rec="${x.id}" title="${esc(x.mensagem || "")}">${x.status === "ok" ? "📄" : x.status === "pendente" ? "…" : "✕"} NF ${x.numnota}</span>`).join("")}</div>` : ""}`;
    const inp = el("canNf");
    inp.oninput = () => { c.nf = inp.value; };
    el("canForm").onsubmit = (e) => { e.preventDefault(); canBuscar(inp.value, false); };
    // Enter busca (Shift+Enter quebra a linha); colar uma coluna do Excel funciona: cada linha é uma nota
    inp.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (!buscando) canBuscar(inp.value, false); } };
    t.querySelectorAll("[data-denovo]").forEach((x) => x.onclick = (e) => { e.preventDefault(); const it = c.itens.find((i) => i.nf === x.dataset.denovo); if (it) canPedir([it], true, c.vez); });
    t.querySelectorAll("[data-ir]").forEach((x) => x.onclick = () => t.querySelector(`section[data-nf="${x.dataset.ir}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
    c.itens.forEach((it) => ((it.consulta && it.consulta.resultado && it.consulta.resultado.notas) || []).forEach((n) => { c.notas[canPdfChave(n)] = n; }));
    t.querySelectorAll("[data-nfpdf]").forEach((x) => { x.onclick = () => canNfPdf(x.dataset.nfpdf, !!x.dataset.baixar); x.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); x.onclick(); } }; });
    t.querySelectorAll("[data-copiar]").forEach((x) => x.onclick = async () => { try { await navigator.clipboard.writeText(x.dataset.copiar); toast("Link do canhoto copiado."); } catch (_) { toast("Não consegui copiar; abra o canhoto e copie o endereço.", "err"); } });
    t.querySelectorAll("[data-rec]").forEach((x) => x.onclick = async () => {
      const { data } = await sb.from("canhoto_consultas").select("*").eq("id", +x.dataset.rec).maybeSingle();
      if (!data) return;
      if (data.status === "pendente") return canBuscar(String(data.numnota), true);
      c.vez++; Object.assign(c, { nf: String(data.numnota), erro: null, itens: [{ nf: String(data.numnota), pronto: true, consulta: data, guardada: true, erro: null }] }); render();
    });
    if (!c.itens.length && !c.erro && window.matchMedia("(min-width: 900px)").matches) inp.focus();
  }

  // ---- DANFE e canhoto pedidos por outra tela (Cobrança): os mesmos caminhos da tela Canhotos, sem passar por ela.
  // danfeDireto abre a aba já no clique (precisa ser chamado direto do clique) e coloca o PDF nela quando fica pronto.
  async function danfeDireto(n) {
    let aba = null;
    try { aba = window.open("", "_blank"); if (aba) aba.document.write(`<title>NF ${n.numnota}</title><p style="font:16px system-ui;padding:24px">Montando o PDF da NF ${n.numnota}…</p>`); } catch (_) { aba = null; }
    try {
      const [r] = await Promise.all([canNfXml(n), ...LIBS_DANFE.map(carregarScript)]);
      const JsPDF = window.jspdf && window.jspdf.jsPDF;
      if (!JsPDF || !window.MixDanfe) throw new Error("o gerador de PDF não carregou. Tente de novo.");
      const nf = MixDanfe.ler(r.xml), blob = MixDanfe.montar(JsPDF, nf, { cancelada: !!(r.info && r.info.cancelada), protocolo: r.info && r.info.protocolo }).output("blob");
      if (aba && !aba.closed) { const url = URL.createObjectURL(blob); aba.location.replace(url); setTimeout(() => URL.revokeObjectURL(url), 10 * 60000); }
      else { baixarArquivo(blob, MixDanfe.nomeArquivo(nf)); toast("PDF da NF baixado: " + MixDanfe.nomeArquivo(nf)); }
    } catch (e) { if (aba && !aba.closed) aba.close(); throw new Error(canPdfErro(String(e.message || e))); }
  }
  // Devolve a linha de canhoto_consultas respondida (guardada nas últimas 12 h com foto, ou pedida agora ao agente)
  async function canhotoDireto(nf) {
    const num = Number(nf);
    const { data: ja, error: e0 } = await sb.from("canhoto_consultas").select("*").eq("numnota", num).eq("status", "ok")
      .gte("criado_em", new Date(Date.now() - 12 * 3600e3).toISOString()).order("id", { ascending: false }).limit(5);
    if (e0) throw new Error(canErro(e0.message));
    const guardada = (ja || []).find((x) => (x.resultado?.entregas || []).some((e) => (e.fotos || []).length));
    if (guardada) return guardada;
    const { data: novo, error } = await sb.from("canhoto_consultas").insert({ numnota: num }).select("id").single();
    if (error) throw new Error(canErro(error.message));
    const t0 = Date.now();
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000));
      const { data: r } = await sb.from("canhoto_consultas").select("*").eq("id", novo.id).maybeSingle();
      if (r && r.status !== "pendente") return r;
      if (Date.now() - t0 > 150000) throw new Error("O agente do Winthor não respondeu. Tente de novo em alguns minutos.");
    }
  }

  // ------------------------------------------------------------------ COBRANÇA E INADIMPLÊNCIA
  // A tela inteira fica em cobranca.js (carregado só quando alguém abre); aqui só as ferramentas que ela usa.
  function telaCobranca(t) {
    if (!COB) { t.innerHTML = `<div class="vazio">Esta rotina não está liberada para o seu usuário. Peça ao administrador (Administração › Usuários › Rotinas liberadas).</div>`; return; }
    if (!window.MixCobranca) {
      t.innerHTML = `<div class="vazio">Carregando a cobrança…</div>`;
      carregarScript("cobranca.js").then(() => { if (S.rota === "cobranca") render(); }, (e) => { if (S.rota === "cobranca") t.innerHTML = `<div class="msg err">Não consegui abrir a tela de cobrança. Verifique a internet e tente de novo.</div>`; });
      return;
    }
    MixCobranca.tela(t, { sb, S, P, PERM, D, tudo, esc, brl, hoje, render, abrirContato, abrirLoja,
      definirVendedor: (v) => { if (!SUP || String(S.sel || "") === String(v || "")) return; S.sel = String(v || ""); LS.set("mc.sel", S.sel); casco(); },
      danfe: danfeDireto, canhoto: canhotoDireto });
  }

  // ------------------------------------------------------------------ AVISOS
  // Cartão do Telegram: quem ainda não conectou vê o botão; o código do link vale 1 dia e é gerado uma vez por sessão
  async function prepararTelegram() {
    if (!S.cfg.telegram_bot || X.semTabelas || tgLigado() || X.tgCodigo || X.tgPedindo) return;
    X.tgPedindo = true;
    const { data } = await sb.rpc("telegram_gerar_codigo");
    X.tgPedindo = false;
    if (data) { X.tgCodigo = data; if (S.rota === "avisos") render(); }
  }
  function blocoTelegram() {
    if (!S.cfg.telegram_bot || X.semTabelas) return "";
    if (tgLigado()) return `<div class="msg ok" style="display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap"><span>✔ Telegram conectado: a agenda do dia, os lembretes e os avisos também chegam por lá.</span><a href="#" id="tgSair" style="font-size:12.5px">desconectar</a></div>`;
    return `<div class="card card-pad" style="margin-bottom:10px"><b>📲 Receba tudo isto também no Telegram</b>
      <div class="muted" style="font-size:13px;margin:4px 0 10px">Agenda do dia, lembretes, entregas e resumos chegam no seu celular. Toque no botão, depois em <b>INICIAR</b> dentro do Telegram.</div>
      ${X.tgCodigo ? `<a class="btn sm" id="tgIr" target="_blank" rel="noopener" href="https://t.me/${esc(S.cfg.telegram_bot)}?start=${esc(X.tgCodigo)}">Conectar Telegram</a> <a href="#" id="tgConferir" style="font-size:12.5px;margin-left:8px">já conectei</a>` : `<span class="muted" style="font-size:13px">Preparando o link…</span>`}</div>`;
  }
  async function conferirTelegram(tentativas) {
    for (let i = 0; i < tentativas; i++) {
      const { data } = await sb.from("telegram_vinculos").select("chat_id,vinculado_em").eq("user_id", P.id).maybeSingle();
      if (data && data.chat_id) { X.tg = data; X.tgCodigo = null; toast("Telegram conectado."); casco(); render(); return true; }
      await new Promise((r) => setTimeout(r, 3000));
    }
    return false;
  }
  const RES_CONTATO = { pedido: "fez pedido", retornar: "voltar a falar", sem_interesse: "sem interesse agora", nao_atendeu: "não atendeu", outro: "outro" };
  const TIPO_CONTATO = { ligacao: "ligação", visita: "visita", whatsapp: "WhatsApp", outro: "contato" };
  const dm = (iso) => iso ? `${String(iso).slice(8, 10)}/${String(iso).slice(5, 7)}` : "";
  function blocoLembretes() {
    const l = lembretes();
    if (!l.length) return "";
    return `<div class="ap-h">⏰ Lembretes de hoje <span class="muted">${l.length}</span></div><div class="lst">${l.map((k) => `<div class="it"><div class="st warn">⏰</div><div class="bd" data-cli="${k.codcli}">
        <div class="t">${esc(k.cliente || nomeCli(k.codcli))}</div>
        <div class="d">${k.retornar_em < hoje() ? `<b style="color:var(--bad)">atrasado desde ${dm(k.retornar_em)}</b> · ` : ""}combinado em ${dm(k.criado_em)} (${TIPO_CONTATO[k.tipo] || "contato"})${k.obs ? " — " + esc(k.obs) : ""}</div>
        <div class="acts"><span class="chip" data-contato="${k.codcli}">✍ Registrar contato</span><span class="chip" data-feito="${k.id}">✔ Já resolvi</span></div></div></div>`).join("")}</div>`;
  }
  function ligarAcompanhamento(t) {
    t.querySelectorAll("[data-contato]").forEach((x) => x.onclick = (e) => { e.stopPropagation(); abrirContato(+x.dataset.contato); });
    t.querySelectorAll("[data-feito]").forEach((x) => x.onclick = async (e) => {
      e.stopPropagation();
      const k = X.contatos.find((c) => c.id === +x.dataset.feito); if (!k) return;
      const quando = new Date().toISOString();
      const { error } = await sb.from("contatos_cliente").update({ lembrete_feito_em: quando }).eq("id", k.id);
      if (error) return toast(error.message, "err");
      k.lembrete_feito_em = quando; casco(); render();
    });
  }
  // Registro do contato com o cliente (ligação, visita, WhatsApp) e, se for o caso, o lembrete para voltar
  function abrirContato(codcli) {
    const c = S.cli.get(codcli) || { codcli };
    const depois = C.addDias(hoje(), 2);
    folha(`<h3>Registrar contato</h3>
      <div class="muted" style="font-size:13px;margin-bottom:10px">${esc(c.fantasia || c.cliente || "Cliente " + codcli)} · ${codcli}</div>
      <form id="ctForm">
        <div class="field"><label>Como foi o contato</label><div class="chips" id="ctTipo">${Object.entries({ ligacao: "📞 Ligação", visita: "🚶 Visita", whatsapp: "💬 WhatsApp" }).map(([v, l], i) => `<span class="chip ${i ? "" : "on"}" data-v="${v}">${l}</span>`).join("")}</div></div>
        <div class="field"><label for="ctRes">Resultado</label><select id="ctRes">
          <option value="pedido">Fez pedido</option><option value="retornar" selected>Voltar a falar outro dia</option><option value="sem_interesse">Sem interesse agora</option><option value="nao_atendeu">Não atendeu</option></select></div>
        <div class="field" id="ctQuandoBox"><label for="ctQuando">Lembrar de voltar em</label><input type="date" id="ctQuando" value="${depois}" min="${hoje()}" style="padding:9px 12px;border:1px solid var(--line);border-radius:9px;font:inherit"></div>
        <div class="field"><label for="ctObs">Observação (opcional)</label><textarea id="ctObs" rows="2" maxlength="300" style="width:100%;font:inherit;padding:9px 12px;border:1px solid var(--line);border-radius:9px;box-sizing:border-box" placeholder="ex.: estoque cheio, pediu para ligar na sexta"></textarea></div>
        <div id="ctMsg"></div>
        <button class="btn block" id="ctOk">Salvar contato</button>
      </form>`);
    let tipo = "ligacao";
    el("ctTipo").querySelectorAll("[data-v]").forEach((x) => x.onclick = () => { tipo = x.dataset.v; el("ctTipo").querySelectorAll(".chip").forEach((y) => y.classList.toggle("on", y === x)); });
    el("ctRes").onchange = () => { el("ctQuandoBox").hidden = el("ctRes").value !== "retornar" && el("ctRes").value !== "nao_atendeu"; };
    el("ctForm").onsubmit = async (e) => {
      e.preventDefault(); el("ctOk").disabled = true;
      const res = el("ctRes").value, comData = !el("ctQuandoBox").hidden && el("ctQuando").value;
      const linha = { codcli, cliente: c.fantasia || c.cliente || null, cod_vendedor: c.cod_vendedor ?? (SUP ? null : P.cod_vendedor), cod_supervisor: c.cod_supervisor ?? null,
        tipo, resultado: res, retornar_em: comData || null, obs: el("ctObs").value.trim() || null };
      const { data, error } = await sb.from("contatos_cliente").insert(linha).select("*").single();
      if (error) { el("ctOk").disabled = false; return Mix.showMsg(el("ctMsg"), /does not exist|schema cache|relation/i.test(error.message) ? "O registro de contatos ainda não foi criado no banco (schema_acompanhamento.sql)." : error.message, "err"); }
      // o contato novo resolve os lembretes antigos deste cliente
      const abertos = X.contatos.filter((k) => k.user_id === P.id && k.codcli === codcli && k.retornar_em && !k.lembrete_feito_em);
      if (abertos.length) { const quando = new Date().toISOString(); await sb.from("contatos_cliente").update({ lembrete_feito_em: quando }).in("id", abertos.map((k) => k.id)); abertos.forEach((k) => { k.lembrete_feito_em = quando; }); }
      X.contatos.push(data); fecharFolha(); toast(comData ? `Contato salvo. Lembrete para ${dm(comData)}.` : "Contato salvo."); casco(); render();
    };
  }

  function telaAvisos(t) {
    prepararTelegram();
    t.innerHTML = `${blocoTelegram()}${blocoLembretes()}${lembretes().length ? `<div class="ap-h">🔔 Avisos</div>` : ""}<div class="lst">${S.notifs.map((n) => `<div class="it" data-n="${n.id}"><div class="st ${n.lida_em ? "" : "warn"}">${{ entrega: "🚚", cobranca: "💳", promotor: "📸", estoque: "⚠️", resumo: "📋", meta: "🎯", agenda: "🗓️", risco: "🚨", fechamento: "🏁", relatorio: "📊", ponto: "⏱️" }[n.tipo] || "🔔"}</div>
      <div class="bd"><div class="t">${esc(n.titulo)}</div><div class="d">${esc((n.corpo || "").split("\n")[0])}</div></div><div class="rt">${new Date(n.criado_em).toLocaleDateString("pt-BR").slice(0, 5)}<br>${hm(n.criado_em)}</div></div>`).join("") || `<div class="vazio">Nenhum aviso ainda.</div>`}</div>
      ${S.notifs.some((n) => !n.lida_em) ? `<p style="text-align:center"><button class="btn ghost sm" id="lerTodos">Marcar todos como lidos</button></p>` : ""}`;
    ligarCliques(t); ligarAcompanhamento(t);
    el("tgIr")?.addEventListener("click", () => { conferirTelegram(40); });
    el("tgConferir")?.addEventListener("click", async (e) => { e.preventDefault(); if (!(await conferirTelegram(1))) toast("Ainda não chegou. No Telegram, toque em INICIAR na conversa com o robô.", "err"); });
    el("tgSair")?.addEventListener("click", async (e) => { e.preventDefault(); await sb.rpc("telegram_desvincular"); X.tg = null; X.tgCodigo = null; render(); });
    el("lerTodos")?.addEventListener("click", async () => { await sb.from("notificacoes").update({ lida_em: new Date().toISOString() }).eq("user_id", P.id).is("lida_em", null); await carregarAvisos(); casco(); render(); });
  }
  async function abrirAviso(id) {
    const n = S.notifs.find((x) => x.id === id); if (!n) return;
    folha(`<h3>${esc(n.titulo)}</h3><div class="muted" style="font-size:12px">${new Date(n.criado_em).toLocaleString("pt-BR")}</div><p style="white-space:pre-line">${esc(n.corpo || "")}</p>
      ${n.link && !n.link.startsWith("app.html#resumo") ? `<a class="btn sm" href="${esc(n.link)}">Abrir</a>` : ""}`);
    if (!n.lida_em) { n.lida_em = new Date().toISOString(); await sb.from("notificacoes").update({ lida_em: n.lida_em }).eq("id", id); casco(); render(); }
  }

  // ------------------------------------------------------------------ DETALHE DA LOJA
  function abrirLoja(codcli) {
    const c = S.cli.get(codcli) || { codcli };
    const d = hoje();
    const g = S.geo.get(codcli);
    const pres = S.presencas.filter((p) => p.codcli === codcli && p.cod_vendedor != null).sort((a, b) => String(b.inicio).localeCompare(String(a.inicio))).slice(0, 5);
    const peds = pedidosDe(codcli).sort((a, b) => String(b.data).localeCompare(String(a.data))).slice(0, 5);
    const pv = S.promVisitas.filter((v) => v.codcli === codcli).sort((a, b) => String(b.data).localeCompare(String(a.data)))[0];
    const ents = S.entregas.filter((e) => e.codcli === codcli).slice(0, 5);
    const tit = X.titulos.get(Number(codcli));
    const conts = X.contatos.filter((k) => k.codcli === codcli).sort((a, b) => String(b.criado_em).localeCompare(String(a.criado_em))).slice(0, 4);
    const end = [c.endereco, c.numero, c.bairro, c.cidade, c.uf].filter(Boolean).join(", ");
    const maps = g ? `https://www.google.com/maps/search/?api=1&query=${g.lat},${g.lng}` : end ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(end)}` : null;
    folha(`<h3>${esc(c.fantasia || c.cliente || "Cliente " + codcli)}</h3>
      <div class="muted" style="font-size:13px">${esc(c.cliente || "")} · ${codcli}${c.vendedor ? " · " + esc(c.vendedor) : ""}</div>
      <div class="muted" style="font-size:13px;margin-top:4px">${esc(end)}</div>
      <div class="acts" style="margin:10px 0;display:flex;gap:6px;flex-wrap:wrap">
        ${c.telefone ? `<a class="chip" href="tel:${esc(String(c.telefone).replace(/\D/g, ""))}">📞 Ligar</a>` : ""}
        ${maps ? `<a class="chip" href="${maps}" target="_blank" rel="noopener">🧭 Rota</a>` : ""}
        <a class="chip" href="#pg/index.html?cli=${codcli}">🧾 Mix do cliente</a>
        <span class="chip" id="fContato">✍ Registrar contato</span>
        ${pv && ((pv.fotos || []).length || (pv.contagem || []).length) ? `<span class="chip" id="fPv">📸 Visita do promotor</span>` : ""}
      </div>
      ${!g || g.origem === "aprendido" ? `<div class="aviso-gps">${g ? "Localização aprendida no app." : "<b>Loja sem localização.</b> Sem ela o app não registra a visita presencial."}<br><button class="btn sm" id="salvarGeo">📍 Estou na loja — salvar localização</button> <span class="muted" id="geoMsg" style="font-size:12px"></span></div>` : ""}
      <table class="mini"><tbody>
        ${tit ? `<tr><th>Títulos vencidos</th><td style="color:var(--bad)"><b>${fmtBRL.format(+tit.valor || 0)}</b> · ${tit.qtd} título(s) · mais antigo há ${tit.dias_atraso} dias${tit.bloqueado ? " · <b>cliente bloqueado</b>" : ""}</td></tr>` : ""}
        <tr><th>Última compra</th><td>${fmtDate(c.ultima_compra)}${c.dias_sem_comprar != null ? ` (${c.dias_sem_comprar} dias)` : ""}</td></tr>
        <tr><th>Contatos</th><td>${conts.map((k) => `${dm(k.criado_em)} · ${TIPO_CONTATO[k.tipo] || "contato"} · ${RES_CONTATO[k.resultado] || k.resultado}${k.retornar_em && !k.lembrete_feito_em ? ` (voltar ${dm(k.retornar_em)})` : ""}${k.obs ? ` — ${esc(k.obs)}` : ""}`).join("<br>") || "—"}</td></tr>
        <tr><th>Visitas presenciais</th><td>${pres.map((p) => `${fmtDate(p.data).slice(0, 5)} ${hm(p.inicio)} (${dur(p.duracao_seg)})`).join("<br>") || "—"}</td></tr>
        <tr><th>Pedidos no mês</th><td>${peds.map((p) => `${fmtDate(p.data).slice(0, 5)} · ${brl(p.valor)}${p.posicao ? " · " + esc(p.posicao) : ""}`).join("<br>") || "—"}</td></tr>
        <tr><th>Última visita do promotor</th><td>${pv ? `${fmtDate(pv.data).slice(0, 5)} · ${rotPromStatus(pv.status)}${pv.checkin ? ` · ${hm(pv.checkin)}${pv.checkout ? "–" + hm(pv.checkout) : ""}` : ""}${pv.justificativa ? ` · ${esc(pv.justificativa)}` : ""}${pv.promotor ? `<br><span class="muted">${esc(pv.promotor)}</span>` : ""}${(pv.fotos || []).length ? ` · <a href="#" id="fPv2">📷 ${(pv.fotos || []).length} foto(s)</a>` : ""}` : "—"}</td></tr>
        <tr><th>Entregas</th><td>${ents.map((e) => `${(ENT[e.status] || ENT.pendente)[2]}${e.ocorrencia ? " — " + esc(e.ocorrencia) : ""}${e.comprovante ? ` · <a href="${esc(e.comprovante)}" target="_blank" rel="noopener">📄 canhoto</a>` : e.canhoto_em ? ` · 📄 canhoto ${hm(e.canhoto_em)}` : ""}`).join("<br>") || "—"}</td></tr>
      </tbody></table>
      ${pv && (pv.contagem || []).length ? `<h3 style="margin-top:14px">Contagem do promotor (${fmtDate(pv.data)})</h3>${tabelaContagem(pv)}` : ""}`);
    el("fPv")?.addEventListener("click", () => abrirPromotor(pv.chave, "fotos"));
    el("fContato")?.addEventListener("click", () => abrirContato(codcli));
    el("fPv2")?.addEventListener("click", (e) => { e.preventDefault(); abrirPromotor(pv.chave, "fotos"); });
    el("salvarGeo")?.addEventListener("click", async () => {
      const m = el("geoMsg");
      const usar = async (pos) => {
        if (pos.coords.accuracy > 60) { m.textContent = `Sinal impreciso (±${Math.round(pos.coords.accuracy)} m). Vá para a frente da loja e tente de novo.`; return; }
        const { data, error } = await sb.rpc("app_salvar_local_loja", { p_codcli: codcli, p_lat: pos.coords.latitude, p_lng: pos.coords.longitude });
        if (error) { m.textContent = error.message; return; }
        S.geo.set(codcli, { codcli, lat: pos.coords.latitude, lng: pos.coords.longitude, origem: "aprendido" }); D.gravarGeo({ codcli, lat: pos.coords.latitude, lng: pos.coords.longitude, raio_m: null, origem: "aprendido" });
        m.textContent = data || "Salvo."; iniciarGps();
      };
      if (G.pos && Date.now() - G.pos.em < 30000) return usar({ coords: { latitude: G.pos.lat, longitude: G.pos.lng, accuracy: G.pos.acc } });
      m.textContent = "Pegando sua localização…";
      navigator.geolocation.getCurrentPosition(usar, (e) => { m.textContent = e.code === 1 ? "Permita a localização para o app." : "Não consegui pegar a localização."; }, { enableHighAccuracy: true, timeout: 30000 });
    });
  }

  function folha(html) {
    fecharFolha();
    const bg = document.createElement("div"); bg.className = "sheet-bg"; bg.id = "folha";
    bg.innerHTML = `<div class="sheet"><button class="fechar" aria-label="Fechar">✕</button>${html}</div>`;
    bg.addEventListener("click", (e) => { if (e.target === bg || e.target.classList.contains("fechar")) fecharFolha(); });
    document.body.appendChild(bg);
  }
  function fecharFolha() { el("folha")?.remove(); }

  // ------------------------------------------------------------------ início
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  root.innerHTML = `<div class="vazio" style="padding-top:40vh"><span class="spinner dark"></span></div>`;
  const salvo = FIN ? null : await D.doCache().catch(() => null);
  if (salvo) {
    // abre na hora com a cópia do aparelho e atualiza em segundo plano
    aplicar(salvo); casco(); render();
    await carregarAvisos(); casco(); render();
    carregar().then(() => { casco(); render(); });
  } else {
    await carregar();
    casco(); render();
  }
  // histórico de compras em segundo plano (alertas de estoque e oportunidades na tela inicial)
  if (!SUP) carregarMix().then(() => { if (S.rota === "inicio") render(); }, () => {});
  sb.from("acessos").insert({ user_id: P.id, tipo: "app" }).then(() => {}, () => {});
  if (LS.get("mc.gps", false)) iniciarGps();
  reenviarPendentes();
  window.addEventListener("online", reenviarPendentes);
  // novidades: avisos a cada 1 min; dados a cada 5 min e ao voltar para o app
  let ultimoAviso = S.notifs[0]?.id || 0;
  setInterval(async () => {
    const { data: topo } = await sb.from("notificacoes").select("id").eq("user_id", P.id).order("criado_em", { ascending: false }).limit(1);
    if (!topo || !topo[0] || topo[0].id === ultimoAviso) return;
    await carregarAvisos();
    const novo = S.notifs[0];
    if (novo && novo.id !== ultimoAviso) {
      ultimoAviso = novo.id; toast(novo.titulo);
      const LN = CAP && window.Capacitor.Plugins.LocalNotifications;
      if (LN) LN.schedule({ notifications: [{ id: novo.id % 2147483647, title: novo.titulo, body: (novo.corpo || "").split("\n")[0], extra: { link: novo.link } }] }).catch(() => {}); if (["entrega", "promotor"].includes(novo.tipo)) await carregar(); casco(); render(); }
  }, 60000);
  setInterval(async () => { if (document.visibilityState === "visible") { await carregar(); casco(); render(); } }, 5 * 60000);
  document.addEventListener("visibilitychange", async () => { if (document.visibilityState === "visible" && S.carregadoEm && Date.now() - S.carregadoEm > 120000) { await carregar(); casco(); render(); } });
})();
