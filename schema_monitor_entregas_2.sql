-- ============================================================
-- Monitor de entregas, parte 2 — eventos do aplicativo do motorista (Fusion)
-- Só ACRESCENTA: 2 tabelas novas e 2 funções novas. Nada do que existe é alterado.
-- Pode ser executado mais de uma vez.
-- ============================================================

-- 1. Uma linha por entrega que teve algum evento no aplicativo do motorista (gravada pelo agente)
create table if not exists public.entregas_eventos (
  chave         text primary key,          -- romaneio|pedido
  romaneio_id   bigint,
  numped        text,
  codcli        bigint,
  cliente       text,
  motorista     text,
  motorista_cod text,
  placa         text,
  carga         text,
  dia           date not null,             -- dia da entrega (ou da chegada / do primeiro evento)
  chegada_em    timestamptz,               -- "Cheguei neste cliente"
  inicio_em     timestamptz,               -- "Entrega iniciada"
  realizada_em  timestamptz,               -- "Entrega realizada"
  canhoto_em    timestamptz,               -- "Envio de canhoto"
  adiada_em     timestamptz,               -- "Adiar a entrega"
  devolvida_em  timestamptz,               -- "Cliente devolveu" / "Devolução parcial"
  devol_parcial boolean not null default false,
  motivo_id     bigint,
  valor         numeric,
  peso          numeric,
  volume        numeric,
  km            numeric,                   -- hodômetro na entrega
  lat           double precision,
  lng           double precision,
  dist_m        int,                       -- distância entre o local da baixa e o endereço do cliente
  ordem         int,                       -- ordem planejada no roteiro
  itens         int,
  obs           text,
  atualizado_em timestamptz not null default now()
);
create index if not exists entregas_eventos_dia_idx on public.entregas_eventos (dia);
create index if not exists entregas_eventos_mot_idx on public.entregas_eventos (motorista, dia);
alter table public.entregas_eventos enable row level security;

-- 2. Uma linha por romaneio (saída do veículo)
create table if not exists public.entregas_romaneios (
  romaneio_id   bigint primary key,
  motorista     text,
  motorista_cod text,
  placa         text,
  carga         text,
  dia           date,
  jornada_em    timestamptz,               -- "Início da jornada do motorista"
  inicio_em     timestamptz,               -- "Início do romaneio"
  fim_em        timestamptz,               -- "Final do romaneio"
  fim_manual    boolean not null default false,
  km_ini        numeric,
  km_fim        numeric,
  peso          numeric,                   -- da carga planejada
  valor         numeric,
  volume        numeric,
  clientes      int,
  cidades       int,
  km_plano      numeric,
  custo_est     numeric,
  capacidade_kg numeric,
  destino       text,
  saida         date,
  atualizado_em timestamptz not null default now()
);
create index if not exists entregas_romaneios_dia_idx on public.entregas_romaneios (dia);
alter table public.entregas_romaneios enable row level security;

-- o agente entra como administrador: só ele grava; a leitura é pelas funções abaixo
drop policy if exists entregas_eventos_admin on public.entregas_eventos;
create policy entregas_eventos_admin on public.entregas_eventos for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists entregas_romaneios_admin on public.entregas_romaneios;
create policy entregas_romaneios_admin on public.entregas_romaneios for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- 3. Resumo por motorista e dia, a partir dos eventos
create or replace function public.entregas_monitor_eventos(p_ini date, p_fim date)
returns table (
  motorista text, dia date,
  app_entregas int, app_clientes int,
  atend_seg bigint, atend_n int,          -- tempo no cliente (chegada -> entrega realizada)
  desloc_seg bigint, desloc_n int,        -- tempo entre a entrega de um cliente e a chegada no seguinte
  valor numeric, peso numeric,
  adiadas int, devolvidas int, parciais int,
  gps_n int, fora_n int,                  -- baixas com GPS / feitas a mais de 300 m do cliente
  ordem_n int, ordem_ok int,              -- clientes com ordem planejada / atendidos na ordem
  romaneios int, km numeric, km_plano numeric, jornada_seg bigint, jornada_n int,
  peso_carga numeric, capacidade numeric, saida_min time
)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not (public.is_admin() or public.tem_permissao('monitor_entregas')) then
    raise exception 'Sem permissão para o monitoramento de entregas';
  end if;
  return query
  with e as (
    select ev.* from public.entregas_eventos ev where ev.dia between p_ini and p_fim
  ),
  par as (   -- uma parada por cliente
    select e.motorista as mot, e.dia as d, coalesce(e.codcli::text, e.chave) as cli,
           min(e.chegada_em) as chegada, max(e.realizada_em) as realizada, min(e.ordem) as ordem,
           count(*) filter (where e.realizada_em is not null) as n_real
      from e group by 1, 2, 3
  ),
  seq as (
    select par.*,
           lag(par.realizada) over (partition by par.mot, par.d order by coalesce(par.chegada, par.realizada)) as ant_real,
           lag(par.ordem) over (partition by par.mot, par.d order by coalesce(par.realizada, par.chegada)) as ant_ordem
      from par where par.n_real > 0
  ),
  p as (
    select seq.mot, seq.d,
           count(*)::int as app_clientes,
           coalesce(sum(extract(epoch from seq.realizada - seq.chegada)) filter (where seq.realizada - seq.chegada between interval '0' and interval '4 hours'), 0)::bigint as atend_seg,
           (count(*) filter (where seq.realizada - seq.chegada between interval '0' and interval '4 hours'))::int as atend_n,
           coalesce(sum(extract(epoch from seq.chegada - seq.ant_real)) filter (where seq.chegada - seq.ant_real between interval '0' and interval '4 hours'), 0)::bigint as desloc_seg,
           (count(*) filter (where seq.chegada - seq.ant_real between interval '0' and interval '4 hours'))::int as desloc_n,
           (count(*) filter (where seq.ordem is not null and seq.ant_ordem is not null))::int as ordem_n,
           (count(*) filter (where seq.ordem is not null and seq.ant_ordem is not null and seq.ordem >= seq.ant_ordem))::int as ordem_ok
      from seq group by 1, 2
  ),
  t as (
    select e.motorista as mot, e.dia as d,
           (count(*) filter (where e.realizada_em is not null))::int as app_entregas,
           coalesce(sum(e.valor) filter (where e.realizada_em is not null), 0) as valor,
           coalesce(sum(e.peso) filter (where e.realizada_em is not null), 0) as peso,
           (count(*) filter (where e.adiada_em is not null))::int as adiadas,
           (count(*) filter (where e.devolvida_em is not null))::int as devolvidas,
           (count(*) filter (where e.devolvida_em is not null and e.devol_parcial))::int as parciais,
           (count(*) filter (where e.realizada_em is not null and e.dist_m is not null))::int as gps_n,
           (count(*) filter (where e.realizada_em is not null and e.dist_m > 300))::int as fora_n
      from e group by 1, 2
  ),
  r as (
    select ro.motorista as mot, ro.dia as d, count(*)::int as romaneios,
           coalesce(sum(ro.km_fim - ro.km_ini) filter (where ro.km_fim - ro.km_ini between 1 and 1500), 0) as km,
           coalesce(sum(ro.km_plano) filter (where ro.km_fim - ro.km_ini between 1 and 1500), 0) as km_plano,
           coalesce(sum(extract(epoch from ro.fim_em - ro.inicio_em)) filter (where ro.fim_em - ro.inicio_em between interval '10 minutes' and interval '20 hours'), 0)::bigint as jornada_seg,
           (count(*) filter (where ro.fim_em - ro.inicio_em between interval '10 minutes' and interval '20 hours'))::int as jornada_n,
           coalesce(sum(ro.peso) filter (where ro.capacidade_kg > 0), 0) as peso_carga,
           coalesce(sum(ro.capacidade_kg) filter (where ro.capacidade_kg > 0 and ro.peso is not null), 0) as capacidade,
           min((ro.inicio_em at time zone 'America/Sao_Paulo')::time) as saida_min
      from public.entregas_romaneios ro where ro.dia between p_ini and p_fim group by 1, 2
  )
  select coalesce(t.mot, r.mot), coalesce(t.d, r.d),
         coalesce(t.app_entregas, 0), coalesce(p.app_clientes, 0),
         coalesce(p.atend_seg, 0), coalesce(p.atend_n, 0), coalesce(p.desloc_seg, 0), coalesce(p.desloc_n, 0),
         coalesce(t.valor, 0), coalesce(t.peso, 0),
         coalesce(t.adiadas, 0), coalesce(t.devolvidas, 0), coalesce(t.parciais, 0),
         coalesce(t.gps_n, 0), coalesce(t.fora_n, 0), coalesce(p.ordem_n, 0), coalesce(p.ordem_ok, 0),
         coalesce(r.romaneios, 0), coalesce(r.km, 0), coalesce(r.km_plano, 0), coalesce(r.jornada_seg, 0), coalesce(r.jornada_n, 0),
         coalesce(r.peso_carga, 0), coalesce(r.capacidade, 0), r.saida_min
    from t
    left join p on p.mot = t.mot and p.d = t.d
    full join r on r.mot = t.mot and r.d = t.d
   order by 2, 1;
end;
$$;
grant execute on function public.entregas_monitor_eventos(date, date) to authenticated;

-- 4. Eventos das entregas de um motorista em um dia (para o detalhe do dia e a lista de adiamentos/devoluções)
create or replace function public.entregas_monitor_eventos_dia(p_motorista text, p_ini date, p_fim date, p_so_problema boolean default false)
returns setof public.entregas_eventos
language plpgsql stable security definer set search_path = public
as $$
begin
  if not (public.is_admin() or public.tem_permissao('monitor_entregas')) then
    raise exception 'Sem permissão para o monitoramento de entregas';
  end if;
  return query
    select * from public.entregas_eventos ev
     where ev.dia between p_ini and p_fim
       and (p_motorista is null or ev.motorista = p_motorista)
       and (not p_so_problema or ev.adiada_em is not null or ev.devolvida_em is not null)
     order by coalesce(ev.chegada_em, ev.realizada_em, ev.adiada_em, ev.devolvida_em)
     limit 600;
end;
$$;
grant execute on function public.entregas_monitor_eventos_dia(text, date, date, boolean) to authenticated;

select 'monitor de entregas, parte 2: tabelas de eventos e funções criadas' as resultado;
