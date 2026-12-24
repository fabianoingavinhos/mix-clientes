-- ============================================================
--  MIX CLIENTES — Cobrança e inadimplência
--  1. Títulos em aberto do contas a receber (um por linha)
--  2. Movimento de 90 dias (emitido e recebido por dia e vendedor)
--  Preenchidas pelo agente do Winthor (rotina COB), a cada 2 horas.
--  Quem vê: administrador (tudo), supervisor (equipe), vendedor (carteira)
--  e quem tem a rotina "cobranca" marcada em Administração > Usuários (tudo).
--  Cole no SQL Editor do Supabase e execute (idempotente).
--  Só acrescenta: nenhuma tabela ou função existente é alterada.
-- ============================================================
create table if not exists public.cobranca_titulos (
  id             bigserial primary key,
  codcli         integer not null,
  cliente        text,
  fantasia       text,
  telefone       text,                         -- telefone de cobrança (ou o principal)
  telefone2      text,                         -- telefone principal, quando diferente do de cobrança
  email          text,                         -- e-mail de cobrança (ou o principal)
  cidade         text,
  bloqueado      boolean not null default false,
  limite         numeric not null default 0,   -- limite de crédito do cliente
  cod_vendedor   integer,
  vendedor       text,
  cod_supervisor integer,
  supervisor     text,
  duplic         text,                         -- número da duplicata (em geral, o da nota)
  prest          text,                         -- parcela
  codcob         text,
  cobranca       text,                         -- nome da cobrança (boleto, cheque, carteira…)
  filial         text,
  numtransvenda  bigint,
  emissao        date,
  vencimento     date not null,
  valor          numeric not null
);
create index if not exists cobranca_titulos_vend_idx on public.cobranca_titulos (cod_vendedor);
create index if not exists cobranca_titulos_venc_idx on public.cobranca_titulos (vencimento);
create index if not exists cobranca_titulos_cli_idx  on public.cobranca_titulos (codcli);

create table if not exists public.cobranca_movimento (
  id             bigserial primary key,
  dia            date not null,
  cod_vendedor   integer,
  vendedor       text,
  cod_supervisor integer,
  supervisor     text,
  emitido        numeric not null default 0,   -- títulos emitidos no dia
  emitido_qtd    integer not null default 0,
  recebido       numeric not null default 0,   -- recebido no dia
  recebido_qtd   integer not null default 0,
  rec_atraso     numeric not null default 0,   -- parte recebida depois do vencimento
  rec_dias_pond  numeric not null default 0    -- soma de (valor recebido x dias de atraso)
);
create index if not exists cobranca_movimento_vend_idx on public.cobranca_movimento (cod_vendedor);

create table if not exists public.cobranca_meta (
  id            integer primary key default 1 check (id = 1),
  atualizado_em timestamptz,
  linhas        integer,
  arquivo       text
);

alter table public.cobranca_titulos   enable row level security;
alter table public.cobranca_movimento enable row level security;
alter table public.cobranca_meta      enable row level security;

drop policy if exists cobranca_titulos_select on public.cobranca_titulos;
create policy cobranca_titulos_select on public.cobranca_titulos
  for select to authenticated using (public.app_pode_ver(cod_vendedor, cod_supervisor) or public.tem_permissao('cobranca'));
drop policy if exists cobranca_titulos_admin on public.cobranca_titulos;
create policy cobranca_titulos_admin on public.cobranca_titulos
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists cobranca_movimento_select on public.cobranca_movimento;
create policy cobranca_movimento_select on public.cobranca_movimento
  for select to authenticated using (public.app_pode_ver(cod_vendedor, cod_supervisor) or public.tem_permissao('cobranca'));
drop policy if exists cobranca_movimento_admin on public.cobranca_movimento;
create policy cobranca_movimento_admin on public.cobranca_movimento
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists cobranca_meta_select on public.cobranca_meta;
create policy cobranca_meta_select on public.cobranca_meta for select to authenticated using (true);
drop policy if exists cobranca_meta_admin on public.cobranca_meta;
create policy cobranca_meta_admin on public.cobranca_meta for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

grant select, insert, update, delete on public.cobranca_titulos, public.cobranca_movimento to authenticated;
grant select, insert, update on public.cobranca_meta to authenticated;
grant usage, select on sequence public.cobranca_titulos_id_seq, public.cobranca_movimento_id_seq to authenticated;

-- Usadas pelo agente a cada sincronização (só administrador)
create or replace function public.admin_limpar_cobranca()
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'Acesso negado'; end if;
  truncate table public.cobranca_titulos, public.cobranca_movimento;
end;
$$;
create or replace function public.admin_registrar_upload_cobranca(p_linhas integer, p_arquivo text)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'Acesso negado'; end if;
  insert into public.cobranca_meta (id, atualizado_em, linhas, arquivo)
  values (1, now(), p_linhas, p_arquivo)
  on conflict (id) do update set atualizado_em = excluded.atualizado_em, linhas = excluded.linhas, arquivo = excluded.arquivo;
end;
$$;
grant execute on function public.admin_limpar_cobranca() to authenticated;
grant execute on function public.admin_registrar_upload_cobranca(integer, text) to authenticated;

select 'cobrança: títulos em aberto, movimento e funções criados' as resultado;
