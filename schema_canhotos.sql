-- ============================================================
--  MIX CLIENTES — Canhotos de entrega por nota fiscal (financeiro / cobrança)
--  1. Permissões por usuário (rotinas que o administrador marca para cada um)
--  2. Perfil "Financeiro" (não vê as telas de venda; só as rotinas marcadas)
--  3. Fila de consultas de canhoto, atendida pelo agente do Winthor/Fusion
--  Cole no SQL Editor do Supabase e execute (idempotente).
--  Só acrescenta: nenhuma função ou tabela que o site já usa é alterada,
--  a não ser a lista de perfis aceitos em profiles.role (ganha 'financeiro').
-- ============================================================

-- ------------------------------------------------------------
-- 1. Permissões por usuário
-- ------------------------------------------------------------
alter table public.profiles add column if not exists permissoes text[] not null default '{}';

-- Administrador tem todas; os demais, só as que foram marcadas em Administração > Usuários
create or replace function public.tem_permissao(p_rotina text)
returns boolean
language sql stable security definer set search_path = public
as $$
  select coalesce((
    select p.role = 'admin' or p_rotina = any(p.permissoes)
    from public.profiles p where p.id = auth.uid()), false);
$$;
grant execute on function public.tem_permissao(text) to authenticated;

-- ------------------------------------------------------------
-- 2. Perfil "Financeiro"
-- ------------------------------------------------------------
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.profiles'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%role%'
  loop
    execute format('alter table public.profiles drop constraint %I', c.conname);
  end loop;
  alter table public.profiles add constraint profiles_role_check
    check (role in ('admin','supervisor','vendedor','financeiro'));
end $$;

-- Define perfil e rotinas de um usuário (só admin). Usada pela tela de usuários junto com as funções antigas,
-- que continuam como estão. Perfil Financeiro não tem código de vendedor nem de supervisor.
create or replace function public.admin_definir_acesso(
  p_user_id uuid, p_role text, p_permissoes text[], p_nome text default null
) returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'Acesso negado'; end if;
  if p_role not in ('admin','supervisor','vendedor','financeiro') then raise exception 'Perfil inválido'; end if;
  if p_user_id = auth.uid() and p_role <> 'admin' then raise exception 'Você não pode tirar o próprio perfil de administrador'; end if;
  update public.profiles
     set role           = p_role,
         permissoes     = coalesce(p_permissoes, '{}'),
         nome           = coalesce(nullif(trim(p_nome), ''), nome),
         cod_vendedor   = case when p_role = 'financeiro' then null else cod_vendedor end,
         cod_supervisor = case when p_role = 'financeiro' then null else cod_supervisor end
   where id = p_user_id;
  if not found then raise exception 'Usuário não encontrado'; end if;
end;
$$;
grant execute on function public.admin_definir_acesso(uuid, text, text[], text) to authenticated;

-- ------------------------------------------------------------
-- 3. Consultas de canhoto por NF
--    O site insere a NF (status 'pendente'); o agente responde em 'resultado'.
-- ------------------------------------------------------------
create table if not exists public.canhoto_consultas (
  id           bigserial primary key,
  numnota      bigint not null check (numnota > 0),
  status       text not null default 'pendente'
               check (status in ('pendente','ok','nao_encontrada','erro')),
  mensagem     text,
  resultado    jsonb,          -- { nf, notas: [...Winthor], entregas: [...Fusion, com fotos], avisos: [...] }
  pedido_por   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  criado_em    timestamptz not null default now(),
  concluido_em timestamptz
);
create index if not exists canhoto_consultas_nf_idx       on public.canhoto_consultas (numnota, criado_em desc);
create index if not exists canhoto_consultas_pendente_idx on public.canhoto_consultas (id) where status = 'pendente';
create index if not exists canhoto_consultas_quem_idx     on public.canhoto_consultas (pedido_por, criado_em desc);

alter table public.canhoto_consultas enable row level security;

-- Quem tem a rotina marcada vê todas as consultas (uma NF já consultada por um colega abre na hora)
drop policy if exists canhoto_consultas_select on public.canhoto_consultas;
create policy canhoto_consultas_select on public.canhoto_consultas
  for select to authenticated using (public.tem_permissao('canhotos'));

-- Só pede consulta em nome próprio, e sempre como 'pendente' e sem resultado
drop policy if exists canhoto_consultas_insert on public.canhoto_consultas;
create policy canhoto_consultas_insert on public.canhoto_consultas
  for insert to authenticated
  with check (public.tem_permissao('canhotos') and pedido_por = auth.uid()
              and status = 'pendente' and resultado is null and concluido_em is null);

-- Quem responde é o agente (login de administrador)
drop policy if exists canhoto_consultas_admin on public.canhoto_consultas;
create policy canhoto_consultas_admin on public.canhoto_consultas
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

grant select, insert, update, delete on public.canhoto_consultas to authenticated;
grant usage, select on sequence public.canhoto_consultas_id_seq to authenticated;

-- Uso da rotina por usuário (Administração): quem consultou o quê
create or replace function public.admin_canhotos_uso(limite integer default 200)
returns table (criado_em timestamptz, login text, nome text, numnota bigint, status text, mensagem text)
language sql stable security definer set search_path = public
as $$
  select c.criado_em, p.login, p.nome, c.numnota, c.status, c.mensagem
  from public.canhoto_consultas c
  left join public.profiles p on p.id = c.pedido_por
  where public.is_admin()
  order by c.criado_em desc
  limit greatest(1, least(coalesce(limite, 200), 1000));
$$;
grant execute on function public.admin_canhotos_uso(integer) to authenticated;

select 'canhotos: permissões, perfil financeiro e fila de consultas criados' as resultado;
