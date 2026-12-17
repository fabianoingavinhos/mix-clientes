-- ============================================================
--  MIX CLIENTES — Histórico do cliente mês a mês (valor, mix e compras)
--  Alimentada pelo agente Winthor (rotina HIST, sql/historico-cliente.sql).
--  Só ACRESCENTA objetos novos: não altera nada do que o site usa.
--  Pode ser executado mais de uma vez.
-- ============================================================

create table if not exists public.cliente_historico (
  id              bigserial primary key,
  codcli          integer not null,
  cliente         text,
  cod_vendedor    integer,
  vendedor        text,
  cod_supervisor  integer,
  supervisor      text,
  mes             date not null,       -- 1º dia do mês
  valor           numeric not null default 0,   -- venda líquida (faturado − devolução)
  mix             integer not null default 0,   -- produtos diferentes comprados no mês
  compras         integer not null default 0,   -- notas de venda no mês
  fat             numeric,
  dev             numeric
);
create index if not exists cliente_historico_vend_idx   on public.cliente_historico (cod_vendedor, mes);
create index if not exists cliente_historico_codcli_idx on public.cliente_historico (codcli, mes);
create index if not exists cliente_historico_sup_idx    on public.cliente_historico (cod_supervisor);

alter table public.cliente_historico enable row level security;

-- Mesma regra do comparativo: vendedor vê a carteira dele, supervisor a equipe, admin tudo
drop policy if exists cliente_historico_select on public.cliente_historico;
create policy cliente_historico_select on public.cliente_historico
  for select to authenticated
  using (
    (select p.role from public.profiles p where p.id = auth.uid()) = 'admin'
    or cliente_historico.cod_supervisor = (select p.cod_supervisor from public.profiles p where p.id = auth.uid() and p.role = 'supervisor')
    or cliente_historico.cod_vendedor   = (select p.cod_vendedor   from public.profiles p where p.id = auth.uid() and p.role = 'vendedor')
  );
drop policy if exists cliente_historico_insert_admin on public.cliente_historico;
create policy cliente_historico_insert_admin on public.cliente_historico
  for insert to authenticated
  with check (public.is_admin());

create table if not exists public.cliente_historico_meta (
  id            integer primary key default 1 check (id = 1),
  atualizado_em timestamptz,
  linhas        integer,
  arquivo       text
);
alter table public.cliente_historico_meta enable row level security;
drop policy if exists cliente_historico_meta_select on public.cliente_historico_meta;
create policy cliente_historico_meta_select on public.cliente_historico_meta for select to authenticated using (true);
drop policy if exists cliente_historico_meta_write on public.cliente_historico_meta;
create policy cliente_historico_meta_write on public.cliente_historico_meta for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

create or replace function public.admin_limpar_cliente_historico()
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'Acesso negado'; end if;
  truncate table public.cliente_historico restart identity;
end;
$$;

create or replace function public.admin_registrar_upload_cliente_historico(p_linhas integer, p_arquivo text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'Acesso negado'; end if;
  insert into public.cliente_historico_meta (id, atualizado_em, linhas, arquivo)
  values (1, now(), p_linhas, p_arquivo)
  on conflict (id) do update
    set atualizado_em = excluded.atualizado_em, linhas = excluded.linhas, arquivo = excluded.arquivo;
end;
$$;

-- Resumo por vendedor e mês (para a visão da equipe). Respeita a mesma regra de quem vê o quê.
create or replace function public.historico_equipe()
returns table (cod_vendedor integer, vendedor text, cod_supervisor integer, supervisor text, mes date,
               valor numeric, clientes integer, mix_soma integer, compras integer)
language sql stable security invoker set search_path = public
as $$
  select h.cod_vendedor, max(h.vendedor), max(h.cod_supervisor), max(h.supervisor), h.mes,
         sum(h.valor), (count(*) filter (where h.compras > 0))::int, sum(h.mix)::int, sum(h.compras)::int
    from public.cliente_historico h
   group by h.cod_vendedor, h.mes
   order by h.cod_vendedor, h.mes;
$$;

grant execute on function public.admin_limpar_cliente_historico() to authenticated;
grant execute on function public.admin_registrar_upload_cliente_historico(integer, text) to authenticated;
grant execute on function public.historico_equipe() to authenticated;

select 'histórico do cliente: tabela e funções criadas' as resultado;
