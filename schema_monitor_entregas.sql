-- ============================================================
-- Monitoramento de entregas — desempenho dos motoristas
-- Só ACRESCENTA: 1 tabela nova e 4 funções novas. Nada do que existe é alterado.
-- Pode ser executado mais de uma vez.
-- ============================================================

-- 1. Resumo por motorista e por dia. Fica guardado mesmo depois que as entregas antigas saem da tabela "entregas".
create table if not exists public.entregas_motorista_dia (
  motorista         text not null,
  dia               date not null,
  entregas          int  not null default 0,  -- entregas com baixa nesse dia (dia da baixa)
  paradas           int  not null default 0,  -- clientes diferentes atendidos nesse dia
  primeira          time,                     -- hora da primeira baixa
  ultima            time,                     -- hora da ultima baixa
  canhotos          int  not null default 0,  -- entregas com canhoto enviado
  mesmo_dia         int  not null default 0,  -- entregues no mesmo dia da saida da carga
  dias_soma         int  not null default 0,  -- soma dos dias entre a saida e a entrega
  lote              int  not null default 0,  -- clientes baixados menos de 2 min depois do anterior
  saidas            int  not null default 0,  -- entregas que sairam nesse dia (dia da saida)
  saidas_entregues  int  not null default 0,
  saidas_abertas    int  not null default 0,  -- sairam nesse dia e continuam sem baixa
  saidas_problema   int  not null default 0,  -- ocorrencia, devolucao ou nao entregue
  veiculos          text,
  atualizado_em     timestamptz not null default now(),
  primary key (motorista, dia)
);
alter table public.entregas_motorista_dia enable row level security;
-- sem politica de leitura direta: so pelas funcoes abaixo, que conferem a permissao.

-- 2. Calculo a partir da tabela entregas (uso interno)
create or replace function public.entregas_monitor_calc()
returns table (
  motorista text, dia date, entregas int, paradas int, primeira time, ultima time, canhotos int, mesmo_dia int,
  dias_soma int, lote int, saidas int, saidas_entregues int, saidas_abertas int, saidas_problema int, veiculos text
)
language sql stable security definer set search_path = public
as $$
  with e as (
    select coalesce(nullif(trim(en.motorista), ''), '(sem motorista)') as mot,
           coalesce(en.codcli::text, en.chave) as cli,
           en.status, en.data_ref, en.veiculo,
           (en.entregue_em at time zone 'America/Sao_Paulo') as loc,
           (en.comprovante is not null or en.canhoto_em is not null) as tem_canhoto
      from public.entregas en
  ),
  ent as (
    select mot, loc::date as dia, cli, min(loc) as t, count(*) as n,
           count(*) filter (where tem_canhoto) as can,
           count(*) filter (where loc::date <= data_ref) as mesmo,
           sum(greatest(loc::date - data_ref, 0)) as dias
      from e
     where status = 'entregue' and loc is not null
     group by 1, 2, 3
  ),
  seq as (
    select ent.*, t - lag(t) over (partition by mot, dia order by t) as gap from ent
  ),
  a as (
    select mot, dia, sum(n)::int as entregas, count(*)::int as paradas, min(t)::time as primeira, max(t)::time as ultima,
           sum(can)::int as canhotos, sum(mesmo)::int as mesmo_dia, sum(dias)::int as dias_soma,
           (count(*) filter (where gap < interval '2 minutes'))::int as lote
      from seq group by 1, 2
  ),
  b as (
    select mot, data_ref as dia, count(*)::int as saidas,
           (count(*) filter (where status = 'entregue'))::int as saidas_entregues,
           (count(*) filter (where status in ('em_rota', 'pendente')))::int as saidas_abertas,
           (count(*) filter (where status in ('ocorrencia', 'devolvida', 'nao_entregue')))::int as saidas_problema,
           string_agg(distinct veiculo, ', ') as veiculos
      from e where data_ref is not null group by 1, 2
  )
  select coalesce(a.mot, b.mot), coalesce(a.dia, b.dia),
         coalesce(a.entregas, 0), coalesce(a.paradas, 0), a.primeira, a.ultima,
         coalesce(a.canhotos, 0), coalesce(a.mesmo_dia, 0), coalesce(a.dias_soma, 0), coalesce(a.lote, 0),
         coalesce(b.saidas, 0), coalesce(b.saidas_entregues, 0), coalesce(b.saidas_abertas, 0), coalesce(b.saidas_problema, 0), b.veiculos
    from a full join b on a.mot = b.mot and a.dia = b.dia;
$$;
revoke all on function public.entregas_monitor_calc() from public, anon, authenticated;

-- 3. Guarda o resumo. Os 7 primeiros dias que ainda existem em "entregas" não são regravados:
--    é onde as entregas antigas já começaram a sair da tabela e o recálculo ficaria incompleto.
create or replace function public.entregas_monitor_guardar()
returns int
language plpgsql security definer set search_path = public
as $$
declare v_min date; v_n int;
begin
  select min(data_ref) into v_min from public.entregas;
  if v_min is null then return 0; end if;
  insert into public.entregas_motorista_dia as d
        (motorista, dia, entregas, paradas, primeira, ultima, canhotos, mesmo_dia, dias_soma, lote,
         saidas, saidas_entregues, saidas_abertas, saidas_problema, veiculos, atualizado_em)
  select c.motorista, c.dia, c.entregas, c.paradas, c.primeira, c.ultima, c.canhotos, c.mesmo_dia, c.dias_soma, c.lote,
         c.saidas, c.saidas_entregues, c.saidas_abertas, c.saidas_problema, c.veiculos, now()
    from public.entregas_monitor_calc() c
   where c.dia is not null
     and (c.dia >= v_min + 7 or not exists (select 1 from public.entregas_motorista_dia x where x.motorista = c.motorista and x.dia = c.dia))
  on conflict (motorista, dia) do update set
     entregas = excluded.entregas, paradas = excluded.paradas, primeira = excluded.primeira, ultima = excluded.ultima,
     canhotos = excluded.canhotos, mesmo_dia = excluded.mesmo_dia, dias_soma = excluded.dias_soma, lote = excluded.lote,
     saidas = excluded.saidas, saidas_entregues = excluded.saidas_entregues, saidas_abertas = excluded.saidas_abertas,
     saidas_problema = excluded.saidas_problema, veiculos = excluded.veiculos, atualizado_em = now();
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.entregas_monitor_guardar() from public, anon, authenticated;

-- 4. O que a tela chama: resumo por motorista e dia no período.
--    Quem vê: administrador ou usuário com a rotina "monitor_entregas" marcada.
create or replace function public.entregas_monitor(p_ini date, p_fim date)
returns setof public.entregas_motorista_dia
language plpgsql security definer set search_path = public
as $$
begin
  if not (public.is_admin() or public.tem_permissao('monitor_entregas')) then
    raise exception 'Sem permissão para o monitoramento de entregas';
  end if;
  if coalesce((select max(atualizado_em) from public.entregas_motorista_dia), 'epoch'::timestamptz) < now() - interval '10 minutes' then
    perform public.entregas_monitor_guardar();
  end if;
  return query
    select * from public.entregas_motorista_dia d
     where d.dia between p_ini and p_fim
     order by d.dia, d.motorista;
end;
$$;
grant execute on function public.entregas_monitor(date, date) to authenticated;

-- 5. Detalhe de um motorista em um dia: as entregas, na ordem em que foram baixadas.
create or replace function public.entregas_monitor_dia(p_motorista text, p_dia date)
returns table (
  hora timestamptz, codcli bigint, cliente text, numped bigint, status text, carga text, veiculo text,
  saiu_em date, previsao timestamptz, comprovante text, ocorrencia text
)
language plpgsql security definer set search_path = public
as $$
begin
  if not (public.is_admin() or public.tem_permissao('monitor_entregas')) then
    raise exception 'Sem permissão para o monitoramento de entregas';
  end if;
  return query
    select en.entregue_em, en.codcli::bigint, en.cliente::text, en.numped::bigint, en.status::text, en.carga::text, en.veiculo::text,
           en.data_ref, en.previsao, en.comprovante::text, en.ocorrencia::text
      from public.entregas en
     where coalesce(nullif(trim(en.motorista), ''), '(sem motorista)') = p_motorista
       and ( (en.status = 'entregue' and (en.entregue_em at time zone 'America/Sao_Paulo')::date = p_dia)
          or (en.status <> 'entregue' and en.data_ref = p_dia) )
     order by en.entregue_em nulls last, en.cliente
     limit 400;
end;
$$;
grant execute on function public.entregas_monitor_dia(text, date) to authenticated;

select 'monitoramento de entregas: tabela de resumo e funções criadas' as resultado;
